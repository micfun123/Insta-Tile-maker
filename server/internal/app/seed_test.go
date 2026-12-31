package app

import "testing"

// Built-in templates must keep unique ids and stay on the strip, or they render cut off.
func TestBuiltinTemplatesSane(t *testing.T) {
	aspect := map[string]float64{"1:1": 1, "4:5": 0.8, "3:4": 0.75}
	for _, tpl := range builtinTemplates() {
		d := tpl.doc
		width := aspect[d["ratio"].(string)] * float64(d["slideCount"].(int))
		seen := map[string]bool{}
		for _, l := range d["layers"].([]obj) {
			id := l["id"].(string)
			if seen[id] {
				t.Errorf("%s: duplicate id %s", tpl.id, id)
			}
			seen[id] = true
			if l["type"] == "rect" && tpl.id[:15] == "builtin-season-" && !onSomePhoto(d["layers"].([]obj), l) {
				t.Errorf("%s: tape %s is not on a photo", tpl.id, id)
			}
			x, y, w, h := l["x"].(float64), l["y"].(float64), l["w"].(float64), l["h"].(float64)
			rot := num(l["rotation"])
			for _, c := range [][2]float64{{0, 0}, {w, 0}, {w, h}, {0, h}} {
				cx, cy := at(x, y, rot, c[0], c[1])
				// Rotated corners included: anything past the strip is cut off in the export.
				if cx < -0.01 || cy < -0.01 || cx > width+0.01 || cy > 1.01 {
					t.Errorf("%s: layer %s (%v) corner (%.3f, %.3f) is off the strip (%.2f wide)", tpl.id, id, l["type"], cx, cy, width)
					break
				}
			}
		}
	}
}

func onSomePhoto(layers []obj, tape obj) bool {
	cx, cy := at(tape["x"].(float64), tape["y"].(float64), tape["rotation"].(float64), tape["w"].(float64)/2, tape["h"].(float64)/2)
	for _, l := range layers {
		// Photos, or the white card of a polaroid.
		if (l["type"] == "image" || l["type"] == "rect" && l["w"].(float64) > 0.2) && covers(l, cx, cy, 0.03) {
			return true
		}
	}
	return false
}

// num reads a seed number, which is an int when written as a literal 0.
func num(v any) float64 {
	if i, ok := v.(int); ok {
		return float64(i)
	}
	return v.(float64)
}
