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
			x, y, w, h := l["x"].(float64), l["y"].(float64), l["w"].(float64), l["h"].(float64)
			// Rotated layers may poke out a little; anything further is a typo.
			if x < -0.1 || y < -0.1 || x+w > width+0.1 || y+h > 1.1 {
				t.Errorf("%s: layer %s off the strip: x=%.2f y=%.2f w=%.2f h=%.2f (strip %.2f wide)", tpl.id, id, x, y, w, h, width)
			}
		}
	}
}
