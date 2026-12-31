package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
)

// Built-in templates use the same document schema as the web client
// (web/src/model/types.ts). Coordinates are normalized to slide height.

type obj = map[string]any

var noCrop = obj{"scale": 1, "offsetX": 0, "offsetY": 0}

type idGen struct {
	prefix string
	n      int
}

func (g *idGen) next() string { g.n++; return fmt.Sprintf("%s-%d", g.prefix, g.n) }

func (g *idGen) frame() obj {
	return obj{"kind": "frame", "id": g.next(), "imageHash": nil, "crop": noCrop}
}

func (g *idGen) split(dir string, ratios []float64, children ...obj) obj {
	return obj{"kind": "split", "id": g.next(), "dir": dir, "ratios": ratios, "children": children}
}

func (g *idGen) even(dir string, n int) obj {
	r := make([]float64, n)
	c := make([]obj, n)
	for i := range r {
		r[i] = 1 / float64(n)
		c[i] = g.frame()
	}
	return g.split(dir, r, c...)
}

func (g *idGen) layout(x, y, w, h float64, gutter, margin, radius float64, root obj) obj {
	return obj{"id": g.next(), "type": "layout", "x": x, "y": y, "w": w, "h": h, "rotation": 0,
		"gutter": gutter, "margin": margin, "cornerRadius": radius, "root": root}
}

func (g *idGen) text(x, y, w, h float64, text string, size float64) obj {
	return obj{"id": g.next(), "type": "text", "x": x, "y": y, "w": w, "h": h, "rotation": 0,
		"text": text, "fontFamily": "Inter, system-ui, sans-serif", "fontSize": size, "fontStyle": "bold",
		"color": "#111111", "align": "left", "lineHeight": 1.15}
}

func (g *idGen) image(x, y, w, h, rot, radius float64) obj {
	return obj{"id": g.next(), "type": "image", "x": x, "y": y, "w": w, "h": h, "rotation": rot,
		"cornerRadius": radius, "imageHash": nil, "crop": noCrop}
}

func (g *idGen) rect(x, y, w, h, rot float64, fill string, radius float64) obj {
	return obj{"id": g.next(), "type": "rect", "x": x, "y": y, "w": w, "h": h, "rotation": rot,
		"fill": fill, "cornerRadius": radius}
}

type textStyle struct {
	font, style, color, align string
	size, lineHeight          float64
}

func (g *idGen) styled(x, y, w, h, rot float64, text string, st textStyle) obj {
	return obj{"id": g.next(), "type": "text", "x": x, "y": y, "w": w, "h": h, "rotation": rot,
		"text": text, "fontFamily": st.font, "fontSize": st.size, "fontStyle": st.style,
		"color": st.color, "align": st.align, "lineHeight": st.lineHeight}
}

// at returns the point offset by (dx, dy) in the frame of a layer at (x, y) rotated
// rot degrees about its top-left corner, so stacked layers can share one rotation.
func at(x, y, rot, dx, dy float64) (float64, float64) {
	s, c := math.Sincos(rot * math.Pi / 180)
	return x + dx*c - dy*s, y + dx*s + dy*c
}

// polaroid is a white card holding a square photo, with an optional caption below it.
func (g *idGen) polaroid(x, y, w, rot float64, caption string) []obj {
	pad := w * 0.06
	img := w - 2*pad
	h := pad + img + w*0.24
	out := []obj{g.rect(x, y, w, h, rot, "#fffdf8", 6)}
	ix, iy := at(x, y, rot, pad, pad)
	out = append(out, g.image(ix, iy, img, img, rot, 0))
	if caption != "" {
		tx, ty := at(x, y, rot, pad, pad+img+w*0.06)
		out = append(out, g.styled(tx, ty, img, w*0.14, rot, caption,
			textStyle{fontGeorgia, "italic", "#3a3a3a", "center", w * 0.09, 1}))
	}
	return out
}

// taped is a rotated photo with a strip of masking tape across its top edge.
func (g *idGen) taped(x, y, w, h, rot float64) []obj {
	tw, th := 0.13, 0.036
	tx, ty := at(x, y, rot, w/2-tw/2, -th/2)
	return []obj{g.image(x, y, w, h, rot, 0), g.rect(tx, ty, tw, th, rot, "#e8d8a0", 2)}
}

const (
	fontInter   = "Inter, system-ui, sans-serif"
	fontGeorgia = "Georgia, serif"
	fontCourier = "'Courier New', Courier, monospace"
	fontImpact  = "Impact, 'Arial Black', sans-serif"
	// Dingbat glyphs from symbol fonts; chosen because they have no colour-emoji form on phones.
	fontSymbols = "'Noto Sans Symbols 2', 'Apple Symbols', 'Segoe UI Symbol', sans-serif"
	a45         = 0.8 // 4:5 slide width in slide-height units
)

// covers reports whether point (px, py) lies within pad of layer l, rotation included.
func covers(l obj, px, py, pad float64) bool {
	s, c := math.Sincos(-l["rotation"].(float64) * math.Pi / 180)
	dx, dy := px-l["x"].(float64), py-l["y"].(float64)
	u, v := dx*c-dy*s, dx*s+dy*c
	return u >= -pad && u <= l["w"].(float64)+pad && v >= -pad && v <= l["h"].(float64)+pad
}

// scatter places n small glyphs in the gaps between the given layers, so none sit hidden behind a photo.
func (g *idGen) scatter(seed uint64, width float64, n int, glyphs, colors []string, avoid []obj) []obj {
	r := rand.New(rand.NewPCG(seed, 0))
	var out []obj
	for tries := 0; len(out) < n && tries < 20000; tries++ {
		size := 0.04 + r.Float64()*0.06
		x, y := 0.01+r.Float64()*(width-size-0.02), 0.01+r.Float64()*(0.98-size)
		rot, box := r.Float64()*60-30, size*1.2
		hit := false
		for _, c := range [][2]float64{{box, 0}, {box, box}, {0, box}} {
			if cx, cy := at(x, y, rot, c[0], c[1]); cx < 0 || cy < 0 || cx > width || cy > 1 {
				hit = true // rotated box would be cut off at the strip's edge
			}
		}
		for _, l := range append(avoid, out...) {
			if covers(l, x+size/2, y+size/2, size*0.6) {
				hit = true
				break
			}
		}
		if hit {
			continue
		}
		out = append(out, g.styled(x, y, box, box, rot, glyphs[r.IntN(len(glyphs))],
			textStyle{fontSymbols, "normal", colors[r.IntN(len(colors))], "left", size, 1}))
	}
	return out
}

type season struct {
	id, name, bg, ink, title   string
	tapes, glyphs, glyphColors []string
	polaroid                   bool
}

// seasonal is a taped photo dump in a season's colours, with decorations in the gaps.
// Layer order: decorations, photos, tape, title, so tape always sits on the photos.
func seasonal(se season) obj {
	g := &idGen{prefix: se.id}
	var photos, tape []obj
	tapeAt := func(x, y, w, rot float64) {
		tw, th := 0.13, 0.036
		tx, ty := at(x, y, rot, w/2-tw/2, -th/2)
		tape = append(tape, g.rect(tx, ty, tw, th, rot, se.tapes[len(tape)%len(se.tapes)], 2))
	}
	slides := 4
	if se.polaroid {
		slides = 3
		for _, c := range [][3]float64{{0.1, 0.1, -6}, {0.56, 0.3, 5}, {1.14, 0.08, -3}, {1.5, 0.3, 8}, {1.84, 0.1, -4}} {
			photos = append(photos, g.polaroid(c[0], c[1], 0.5, c[2], "")...)
			tapeAt(c[0], c[1], 0.5, c[2])
		}
	} else {
		for _, p := range [][5]float64{
			{0.06, 0.14, 0.5, 0.6, -4}, {0.62, 0.08, 0.34, 0.42, 5}, {0.66, 0.56, 0.42, 0.34, -6},
			{1.16, 0.12, 0.42, 0.52, 3}, {1.62, 0.5, 0.46, 0.4, -3}, {1.98, 0.08, 0.4, 0.36, 6},
			{2.46, 0.18, 0.44, 0.56, -5}, {2.86, 0.5, 0.3, 0.4, 4},
		} {
			photos = append(photos, g.image(p[0], p[1], p[2], p[3], p[4], 0))
			tapeAt(p[0], p[1], p[2], p[4])
		}
	}
	titleY := 0.84
	if se.polaroid {
		titleY = 0.86
	}
	title := g.styled(0.08, titleY, 0.62, 0.07, -2, se.title, textStyle{fontCourier, "bold", se.ink, "left", 0.05, 1})
	width := a45 * float64(slides)
	deco := g.scatter(uint64(len(se.id))*7919, width, 30, se.glyphs, se.glyphColors, append(append([]obj{}, photos...), title))
	layers := append(append(append(deco, photos...), tape...), title)
	return doc("4:5", slides, se.bg, layers...)
}

// digitBars returns the bars, as [x, y, w, h] within a w×h box, that draw a
// digit in the style of a digital clock. Only the digits a template uses are defined.
func digitBars(d rune, w, h, t, gap float64) [][4]float64 {
	m := (h - t) / 2 // top of the middle bar
	top, mid, bottom := [4]float64{0, 0, w, t}, [4]float64{0, m, w, t}, [4]float64{0, h - t, w, t}
	switch d {
	case '0':
		side := h - 2*t - 2*gap
		return [][4]float64{top, {0, t + gap, t, side}, {w - t, t + gap, t, side}, bottom}
	case '2':
		return [][4]float64{top, {w - t, t + gap, t, m - t - 2*gap}, mid, {0, m + t + gap, t, h - t - m - t - 2*gap}, bottom}
	case '7':
		return [][4]float64{top, {w - t, t + gap, t, h - t - gap}}
	}
	panic(fmt.Sprintf("digitBars: no bars for %q", d))
}

func doc(ratio string, slides int, bg string, layers ...obj) obj {
	return obj{"schemaVersion": 1, "ratio": ratio, "slideCount": slides,
		"background": obj{"color": bg, "blurImage": nil}, "layers": layers, "tray": []string{}}
}

func builtinTemplates() []struct {
	id, name string
	doc      obj
} {
	var out []struct {
		id, name string
		doc      obj
	}
	add := func(id, name string, d obj) {
		out = append(out, struct {
			id, name string
			doc      obj
		}{"builtin-" + id, name, d})
	}

	g := &idGen{prefix: "pano"}
	add("panorama-3", "3-slide panorama", doc("4:5", 3, "#ffffff",
		g.layout(0, 0, 3*a45, 1, 0, 0, 0, g.frame())))

	g = &idGen{prefix: "mix"}
	add("grid-mix-5", "5-slide grid mix", doc("4:5", 5, "#ffffff",
		g.layout(0, 0, a45, 1, 12, 0, 0, g.frame()),
		g.layout(a45, 0, a45, 1, 12, 0, 0, g.split("col", []float64{0.5, 0.5}, g.even("row", 2), g.even("row", 2))),
		g.layout(2*a45, 0, a45, 1, 12, 0, 0, g.split("row", []float64{0.6, 0.4}, g.frame(), g.even("col", 2))),
		g.layout(3*a45, 0, a45, 1, 12, 0, 0, g.even("col", 3)),
		g.layout(4*a45, 0, a45, 1, 12, 48, 0, g.frame()),
	))

	g = &idGen{prefix: "twoup"}
	var twoUp []obj
	for i := 0; i < 4; i++ {
		twoUp = append(twoUp, g.layout(float64(i)*a45, 0, a45, 1, 16, 48, 8, g.even("row", 2)))
	}
	add("two-up-4", "2-up × 4", doc("4:5", 4, "#f4f1ea", twoUp...))

	g = &idGen{prefix: "hero"}
	add("hero-details", "Hero + 2 details", doc("4:5", 2, "#ffffff",
		g.layout(0, 0, a45, 1, 0, 0, 0, g.frame()),
		g.layout(a45, 0, a45, 0.86, 20, 40, 12, g.even("col", 2)),
		g.text(a45+40.0/1350, 0.88, a45-80.0/1350, 0.08, "Add a caption", 0.04),
	))

	g = &idGen{prefix: "strip"}
	add("strip-4", "4-slide continuous strip", doc("4:5", 4, "#111111",
		g.layout(0, 0, 4*a45, 1, 24, 48, 0,
			g.split("row", []float64{0.22, 0.14, 0.28, 0.14, 0.22},
				g.frame(), g.even("col", 2), g.frame(), g.even("col", 2), g.frame()))))

	g = &idGen{prefix: "grid"}
	add("grid-1x1", "1:1 grid post", doc("1:1", 1, "#ffffff",
		g.layout(0, 0, 1, 1, 8, 0, 0, g.split("col", []float64{1.0 / 3, 1.0 / 3, 1.0 / 3}, g.even("row", 3), g.even("row", 3), g.even("row", 3)))))

	g = &idGen{prefix: "polaroid"}
	var pol []obj
	for _, c := range []struct {
		x, y, rot float64
		caption   string
	}{
		{0.1, 0.14, -6, "sunday"}, {0.56, 0.34, 5, ""}, {1.14, 0.1, -3, "us, again"},
		{1.5, 0.33, 8, ""}, {1.84, 0.12, -4, "best day"},
	} {
		pol = append(pol, g.polaroid(c.x, c.y, 0.5, c.rot, c.caption)...)
	}
	add("polaroid-wall", "Polaroid wall", doc("4:5", 3, "#e6d9c3", pol...))

	g = &idGen{prefix: "film"}
	film := []obj{g.rect(0, 0.18, 4*a45, 0.64, 0, "#141414", 0)}
	for x := 0.025; x+0.035 < 4*a45; x += 0.08 {
		film = append(film, g.rect(x, 0.2, 0.035, 0.045, 0, "#efe7da", 4), g.rect(x, 0.755, 0.035, 0.045, 0, "#efe7da", 4))
	}
	film = append(film, g.layout(0, 0.29, 4*a45, 0.42, 18, 18, 0, g.even("row", 8)))
	for i := 0; i < 8; i++ {
		film = append(film, g.styled(float64(i)*0.4+0.02, 0.254, 0.36, 0.03, 0, fmt.Sprintf("%d   ▸ %dA", 12+i, 12+i),
			textStyle{fontCourier, "bold", "#f2a03d", "left", 0.022, 1}))
	}
	add("film-strip", "Film strip", doc("4:5", 4, "#efe7da", film...))

	g = &idGen{prefix: "bigtype"}
	cream := "#fff4e0"
	var big []obj
	for i := 0; i < 3; i++ {
		big = append(big, g.layout(float64(i)*a45+0.06, 0.6, a45-0.12, 0.34, 0, 0, 28, g.frame()))
	}
	big = append(big,
		g.styled(0.05, 0.12, 3*a45-0.1, 0.5, 0, "SUMMER", textStyle{fontImpact, "normal", cream, "center", 0.46, 1}),
		g.styled(0.06, 0.035, 0.6, 0.04, 0, "swipe →", textStyle{fontInter, "bold", cream, "left", 0.028, 1}),
		g.styled(2*a45+0.06, 0.035, a45-0.12, 0.04, 0, "see you there", textStyle{fontInter, "bold", cream, "right", 0.028, 1}),
	)
	add("big-type", "Big type", doc("4:5", 3, "#ff5a36", big...))

	g = &idGen{prefix: "mag"}
	white := "#ffffff"
	add("magazine", "Magazine", doc("4:5", 3, "#f7f3ec",
		g.image(0, 0, a45, 1, 0, 0),
		g.styled(0.04, 0.05, a45-0.08, 0.14, 0, "WEEKEND", textStyle{fontImpact, "normal", white, "center", 0.13, 1}),
		g.styled(0.04, 0.205, a45-0.08, 0.04, 0, "The slow issue · Vol. 01", textStyle{fontGeorgia, "italic", white, "center", 0.03, 1}),
		g.styled(0.05, 0.8, 0.42, 0.14, 0, "12 places\nto get lost", textStyle{fontInter, "bold", white, "left", 0.04, 1.1}),
		g.styled(a45+0.05, 0.07, a45-0.1, 0.2, 0, "A long walk\nto nowhere", textStyle{fontGeorgia, "bold", "#1d1d1d", "left", 0.075, 1.1}),
		g.layout(a45+0.05, 0.3, a45-0.1, 0.64, 16, 0, 0, g.split("col", []float64{0.6, 0.4}, g.frame(), g.even("row", 2))),
		g.layout(2*a45, 0, a45, 0.72, 0, 0, 0, g.frame()),
		g.styled(2*a45+0.06, 0.77, a45-0.12, 0.18, 0, "“Nothing happened,\nand it was perfect.”", textStyle{fontGeorgia, "italic", "#1d1d1d", "left", 0.045, 1.2}),
	))

	g = &idGen{prefix: "dump"}
	var dump []obj
	for _, p := range [][5]float64{
		{0.08, 0.16, 0.5, 0.62, -4}, {0.5, 0.08, 0.38, 0.3, 6}, {0.62, 0.5, 0.4, 0.42, -7},
		{1.12, 0.12, 0.4, 0.5, 3}, {1.5, 0.56, 0.48, 0.36, -3}, {1.95, 0.1, 0.5, 0.4, -6},
		{2.0, 0.56, 0.34, 0.36, 5}, {2.56, 0.22, 0.45, 0.56, 4}, {2.98, 0.12, 0.36, 0.32, -8},
		{3.3, 0.46, 0.55, 0.44, 3},
	} {
		dump = append(dump, g.taped(p[0], p[1], p[2], p[3], p[4])...)
	}
	ink := textStyle{fontCourier, "bold", "#222222", "left", 0.05, 1}
	dump = append(dump,
		g.styled(0.1, 0.85, 0.6, 0.07, -2, "photo dump", ink),
		g.styled(3.3, 0.14, 0.6, 0.07, 2, "the end.", ink),
	)
	add("photo-dump", "Photo dump", doc("4:5", 5, "#f2efe9", dump...))

	g = &idGen{prefix: "comic"}
	caption := textStyle{fontImpact, "normal", "#111111", "center", 0.034, 1}
	add("comic-strip", "Comic strip", doc("4:5", 3, "#111111",
		g.layout(0, 0, a45, 1, 24, 36, 0, g.split("col", []float64{0.55, 0.45}, g.frame(), g.even("row", 2))),
		g.layout(a45, 0, a45, 1, 24, 36, 0, g.split("row", []float64{0.4, 0.6}, g.even("col", 2), g.frame())),
		g.layout(2*a45, 0, a45, 1, 24, 36, 0, g.split("col", []float64{0.35, 0.65}, g.even("row", 3), g.frame())),
		g.rect(0.05, 0.045, 0.36, 0.065, 0, "#ffd23f", 0),
		g.styled(0.05, 0.06, 0.36, 0.04, 0, "MEANWHILE...", caption),
		g.rect(a45+0.42, 0.07, 0.32, 0.12, 0, "#ffffff", 60),
		g.styled(a45+0.42, 0.112, 0.32, 0.04, 0, "WAIT, WHAT?!", caption),
		g.rect(2*a45+0.41, 0.885, 0.34, 0.065, 0, "#ffd23f", 0),
		g.styled(2*a45+0.41, 0.902, 0.34, 0.04, 0, "TO BE CONTINUED", textStyle{fontImpact, "normal", "#111111", "center", 0.027, 1}),
	))
	for _, se := range []season{
		{id: "spring", name: "Spring photo dump", bg: "#f1f7ec", ink: "#2f5d3a", title: "Spring photo dump",
			tapes: []string{"#f4b6c2", "#bfe3b4"}, glyphs: []string{"✿", "❀", "✾"}, glyphColors: []string{"#f2a7b8", "#e78aa1", "#9fd08f"}},
		{id: "summer", name: "Summer photo dump", bg: "#fff2d9", ink: "#8a4b12", title: "Summer photo dump", polaroid: true,
			tapes: []string{"#ffd166", "#7fd1c7"}, glyphs: []string{"✺", "✹", "✷"}, glyphColors: []string{"#ffb703", "#fb8500", "#5ec4b6"}},
		{id: "autumn", name: "Autumn photo dump", bg: "#f6ece0", ink: "#6b2f16", title: "Autumn photo dump",
			tapes: []string{"#d9822b", "#a4432a", "#e3b448"}, glyphs: []string{"❦", "❧"}, glyphColors: []string{"#c8642a", "#a4432a", "#d9a23b"}},
		{id: "winter", name: "Winter photo dump", bg: "#e6eef5", ink: "#1f3a5a", title: "Winter photo dump", polaroid: true,
			tapes: []string{"#cfe2f1", "#cfe2f1", "#c8463d"}, glyphs: []string{"❅", "❆"}, glyphColors: []string{"#8fb0cf", "#a9c3db", "#7a9fc4"}},
	} {
		add("season-"+se.id, se.name, seasonal(se))
	}

	// One digit per slide, every bar a photo, so the year builds up as you swipe.
	g = &idGen{prefix: "year"}
	gold := "#f2c14e"
	var bars []obj
	for i, d := range "2027" {
		bx, by := float64(i)*a45+0.12, 0.2
		for _, b := range digitBars(d, a45-0.24, 0.7, 0.13, 0.012) {
			bars = append(bars, g.image(bx+b[0], by+b[1], b[2], b[3], 0, 18))
		}
	}
	title := g.styled(0.12, 0.05, a45-0.24, 0.11, 0, "best of", textStyle{fontGeorgia, "italic", gold, "left", 0.09, 1})
	sparkles := g.scatter(2027, 4*a45, 36, []string{"✦", "✧"}, []string{gold, "#ffe08a", "#c9a23a"}, append(append([]obj{}, bars...), title))
	add("best-of-2027", "Best of 2027", doc("4:5", 4, "#11141d", append(append(sparkles, bars...), title)...))
	return out
}

func (a *App) seedBuiltinTemplates(ctx context.Context) error {
	now := a.now().Unix()
	for _, t := range builtinTemplates() {
		b, err := json.Marshal(t.doc)
		if err != nil {
			return err
		}
		_, err = a.db.ExecContext(ctx, `INSERT INTO templates (id, user_id, name, doc, is_builtin, version, created_at, updated_at)
			VALUES (?, NULL, ?, ?, 1, 1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET name = excluded.name, doc = excluded.doc, updated_at = excluded.updated_at`,
			t.id, t.name, string(b), now, now)
		if err != nil {
			return fmt.Errorf("seed template %s: %w", t.id, err)
		}
	}
	return nil
}
