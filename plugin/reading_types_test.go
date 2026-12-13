package plugin

import (
	"encoding/json"
	"testing"
)

// The Settings inspector gets the reading types from the product, names and
// labels, in the order of the product. A Global Threshold is limited to one of
// those. A refresh of the status alone leaves the list out.
func TestSettingsInspectorGetsTheReadingTypesOfTheProduct(t *testing.T) {
	f := newTileFixture(t)
	f.p.globalSettings.PollInterval = 1000
	f.rec.Take()

	f.p.sendSettingsStatus(settingsAction, "s", true)
	var got json.RawMessage
	for _, ev := range f.rec.Take() {
		if ev.Event == "sendToPropertyInspector" && ev.Context == "s" {
			got = ev.Payload.ReadingTypes
		}
	}
	want := `[{"name":"Humidity","label":"Relative humidity"},{"name":"Flow","label":"Flow"}]`
	if string(got) != want {
		t.Fatalf("readingTypes = %s, want %s", got, want)
	}

	f.p.sendSettingsStatus(settingsAction, "s", false)
	for _, ev := range f.rec.Take() {
		if ev.Event == "sendToPropertyInspector" && ev.Context == "s" && ev.Payload.ReadingTypes != nil {
			t.Fatalf("a refresh of the status carries readingTypes: %s", ev.Payload.ReadingTypes)
		}
	}
}

// Global Thresholds stored before a bridge named its types are read and
// written as they are, and one stored for "Temp" still applies to a reading
// the bridge calls "Temp". A type no product lists is kept too. The text is
// as the plugin writes it, with its escape of the operator.
func TestStoredGlobalThresholdsStayAsTheyAre(t *testing.T) {
	stored := `[{"id":"g1","name":"Hot","text":"","textColor":"","enabled":true,"operator":"\\u003e=","value":80,"backgroundColor":"#ff0000","foregroundColor":"","highlightColor":"","valueTextColor":"","readingType":"Temp"},` +
		`{"id":"g2","name":"Any","text":"","textColor":"","enabled":true,"operator":"\\u003e=","value":1,"backgroundColor":"","foregroundColor":"","highlightColor":"","valueTextColor":""},` +
		`{"id":"g3","name":"Gone","text":"","textColor":"","enabled":true,"operator":"\\u003e=","value":1,"backgroundColor":"","foregroundColor":"","highlightColor":"","valueTextColor":"","readingType":"Frost"}]`
	var gs globalSettings
	if err := json.Unmarshal([]byte(`{"globalThresholds":`+stored+`}`), &gs); err != nil {
		t.Fatal(err)
	}
	written, err := json.Marshal(gs.GlobalThresholds)
	if err != nil {
		t.Fatal(err)
	}
	if string(written) != stored {
		t.Fatalf("stored thresholds changed:\n got %s\nwant %s", written, stored)
	}

	p := &Plugin{globalSettings: gs}
	ids := func(readingType string) string {
		out := ""
		for _, th := range p.resolveThresholdsForEval(nil, nil, readingType) {
			out += th.ID + " "
		}
		return out
	}
	for readingType, want := range map[string]string{
		"Temp":     "g1 g2 ",
		"Frost":    "g2 g3 ",
		"Humidity": "g2 ",
		"":         "g2 ",
	} {
		if got := ids(readingType); got != want {
			t.Errorf("thresholds for a reading of type %q = %q, want %q", readingType, got, want)
		}
	}
}
