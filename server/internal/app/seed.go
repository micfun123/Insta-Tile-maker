package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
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
)

func doc(ratio string, slides int, bg string, layers ...obj) obj {
	return obj{"schemaVersion": 1, "ratio": ratio, "slideCount": slides,
		"background": obj{"color": bg, "blurImage": nil}, "layers": layers, "tray": []string{}}
}

func builtinTemplates() []struct {
	id, name string
	doc      obj
} {
	const a45 = 0.8 // 4:5 slide width in slide-height units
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
		{1.5, 0.36, 8, ""}, {1.84, 0.12, -4, "best day"},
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
