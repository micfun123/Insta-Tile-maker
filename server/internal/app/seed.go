package app

import (
	"context"
	"encoding/json"
	"fmt"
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
