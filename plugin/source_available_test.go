package plugin

import (
	"fmt"
	"testing"
	"time"

	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
)

type availabilityHW struct {
	stubHardwareService
	sources []hwsensorsservice.Source
}

func (h availabilityHW) Sources() ([]hwsensorsservice.Source, error) { return h.sources, nil }

// The inspectors list every source, and are told which of them the plugin
// cannot reach: one that reports itself unavailable, and one that stopped
// polling.
func TestSourcesPayloadTellsWhichSourcesAreReachable(t *testing.T) {
	now := uint64(time.Now().UnixNano())
	stale := uint64(time.Now().Add(-time.Minute).UnixNano())
	p := &Plugin{backend: &testBackend{hw: availabilityHW{sources: []hwsensorsservice.Source{
		stubSource{id: hwsensorsservice.LocalSourceID, pollTime: now, available: true},
		stubSource{id: "remote0", pollTime: now, available: true},
		stubSource{id: "remote1", pollTime: now, available: false},
		stubSource{id: "remote2", pollTime: stale, available: true},
	}}}}
	want := map[string]bool{"": true, "remote0": true, "remote1": false, "remote2": false}
	got := p.sourcesPayload()
	if len(got) != len(want) {
		t.Fatalf("%d sources, want %d", len(got), len(want))
	}
	for _, src := range got {
		if src.Available != want[src.ID] {
			t.Errorf("source %q: available = %v, want %v", src.ID, src.Available, want[src.ID])
		}
	}
}

type noReadingsHW struct{ stubHardwareService }

func (noReadingsHW) ReadingsForSensorID(id string) ([]hwsensorsservice.Reading, error) {
	return nil, fmt.Errorf("readings for sensor id %s do not exist", id)
}

// A sensor without readings empties the Reading list of the inspector, which
// otherwise keeps showing the readings of the sensor it listed before.
func TestReadingsOfAMissingSensorEmptyTheList(t *testing.T) {
	rec := newSDRecorder(t)
	p := &Plugin{sd: rec.sd, backend: &testBackend{hw: noReadingsHW{}}}
	settings := &actionSettings{SensorUID: "remote0::/gone", ReadingID: 1, IsValid: true}
	if _, err := p.sendReadingsToPropertyInspector(readingAction, "r", settings.SensorUID, settings); err == nil {
		t.Fatal("the test double gave readings for a sensor that has none")
	}
	sent := 0
	for _, ev := range rec.take() {
		if ev.Event == "sendToPropertyInspector" {
			sent++
		}
	}
	if sent != 1 {
		t.Fatalf("the inspector was sent %d messages, want the empty list", sent)
	}
}
