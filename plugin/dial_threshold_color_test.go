package plugin

import (
	"image"
	"image/color"
	"testing"
)

// countColor counts the pixels of im that have exactly this colour.
func countColor(im image.Image, want color.RGBA) int {
	n := 0
	r := im.Bounds()
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			if color.RGBAModel.Convert(im.At(x, y)) == want {
				n++
			}
		}
	}
	return n
}

var (
	testGreen  = color.RGBA{0, 255, 0, 255}
	testYellow = color.RGBA{255, 255, 0, 255}
	testWhite  = color.RGBA{255, 255, 255, 255}
)

func shownValueColour(t *testing.T, im image.Image) string {
	t.Helper()
	g, y, w := countColor(im, testGreen), countColor(im, testYellow), countColor(im, testWhite)
	switch {
	case g > 0 && y == 0 && w == 0:
		return "green"
	case y > 0 && g == 0 && w == 0:
		return "yellow"
	case w > 0 && g == 0 && y == 0:
		return "white"
	}
	t.Fatalf("value text colour unclear: green %d, yellow %d, white %d pixels", g, y, w)
	return ""
}

// hwinfo #145: a page of a dial with a lowest threshold that always matches
// shows the colour of that threshold, also after a higher threshold matched
// and stopped matching.
func TestDialPageShowsTheColourOfTheLowestThreshold(t *testing.T) {
	p, _ := valuePlugin(t)
	// Reading 1 is 20 %.
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{
		valueOptions: valueOptions{Min: 0, Max: 100, ValueTextColor: "#ffffff", TitleColor: "#b7b7b7",
			Thresholds: []Threshold{
				{ID: "low", Name: "LOW", Enabled: true, Operator: ">=", Value: 0, ValueTextColor: "#00ff00"},
				{ID: "medium", Name: "MEDIUM", Enabled: true, Operator: ">=", Value: 80, ValueTextColor: "#ffff00"},
				{ID: "high", Name: "HIGH", Enabled: true, Operator: ">=", Value: 90, ValueTextColor: "#ff0000"},
			}},
		SensorUID: localUID, ReadingID: 1, IsValid: true,
	}}})
	pageID := settings.Pages[0].PageID
	setMedium := func(value string) {
		pageMessage(t, p, "dl", pageID, "sendToPlugin", map[string]interface{}{"sdpi_collection": map[string]interface{}{
			"key": "thresholdValue", "value": value, "thresholdId": "medium"}})
	}

	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("LOW matches, the value is %s", got)
	}
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("LOW matches, on the second tick the value is %s", got)
	}

	setMedium("10")
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "yellow" {
		t.Fatalf("MEDIUM matches, the value is %s", got)
	}

	setMedium("80")
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("MEDIUM stopped matching, the value is %s", got)
	}
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("MEDIUM stopped matching, a tick later the value is %s", got)
	}

	// The inspector of the dial sends its copy of the dial, as it does for
	// every change of the dial itself. Up to hwinfo 3.1.4 and lhm 2.1.1 the
	// dial took the page from that copy and put the normal colours on.
	sendDialSettings(t, p, "dl", map[string]interface{}{"showIndicator": true, "pages": []map[string]interface{}{
		{"pageId": pageID, "currentThresholdId": "low", "valueTextColor": "#ffffff"}}})
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("the inspector sent the dial, the value is %s", got)
	}

	// The value colour of the page is set while LOW is active.
	pageMessage(t, p, "dl", pageID, "sendToPlugin", map[string]interface{}{"sdpi_collection": map[string]interface{}{
		"key": "valuetext", "value": "#ffffff"}})
	tickDial(p, "dl")
	if got := shownValueColour(t, pageImage(t, p, "dl", 0)); got != "green" {
		t.Fatalf("the value colour of the page was set while LOW matches, the value is %s", got)
	}
}
