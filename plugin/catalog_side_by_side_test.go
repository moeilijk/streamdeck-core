package plugin

import (
	"fmt"
	"sync"
	"testing"
	"time"

	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck/sdtest"
)

// slowHW answers a call for readings after a wait, as a bridge in another
// process does, and keeps how many calls were open at the same time.
type slowHW struct {
	askedHW
	wait    time.Duration
	sensors []hwsensorsservice.Sensor

	open, most int
	openMu     sync.Mutex
}

func (h *slowHW) Sensors() ([]hwsensorsservice.Sensor, error) { return h.sensors, nil }

func (h *slowHW) ReadingsForSensorID(uid string) ([]hwsensorsservice.Reading, error) {
	h.openMu.Lock()
	h.open++
	if h.open > h.most {
		h.most = h.open
	}
	h.openMu.Unlock()
	time.Sleep(h.wait)
	h.openMu.Lock()
	h.open--
	h.openMu.Unlock()
	return []hwsensorsservice.Reading{
		valueReading{stubReading{id: 1, typ: "Load", typeName: "Load", label: "first of " + uid, unit: "%"}, 1},
		valueReading{stubReading{id: 2, typ: "Load", typeName: "Load", label: "second of " + uid, unit: "%"}, 2},
	}, nil
}

// An inspector waits for the catalog before it shows itself. The catalog
// holds the readings of every sensor of a source, and the plugin asks the
// bridge for them per sensor: side by side, so the wait is that of a few
// calls and not of one call per sensor. The readings stay in the order of
// the sensors.
func TestCatalogAsksTheReadingsOfItsSensorsSideBySide(t *testing.T) {
	rec := sdtest.NewRecorder(t)
	d, err := NewTestDeck(rec.SD(), time.Second, "")
	if err != nil {
		t.Fatal(err)
	}
	const sensors = 16
	hw := &slowHW{wait: 25 * time.Millisecond}
	for i := 0; i < sensors; i++ {
		hw.sensors = append(hw.sensors, catalogSensor{id: fmt.Sprintf("/s%02d", i), name: fmt.Sprintf("Sensor %d", i)})
	}
	hw.nextPoll()
	d.SetBackend(&testBackend{hw: hw})
	p := d.Plugin()
	d.InvalidateSources()

	began := time.Now()
	catalog := p.buildCatalog(hw.sensors, hwsensorsservice.LocalSourceID, true)
	took := time.Since(began)

	if oneByOne := sensors * hw.wait; took > oneByOne/3 {
		t.Fatalf("the catalog of %d sensors took %v, one call after the other takes %v: want at most a third of that", sensors, took, oneByOne)
	}
	if hw.most > catalogReadingsAtOnce {
		t.Fatalf("%d calls were open at the same time, want at most %d", hw.most, catalogReadingsAtOnce)
	}
	if len(catalog.Readings) != sensors*2 {
		t.Fatalf("the catalog has %d readings, want %d", len(catalog.Readings), sensors*2)
	}
	for i := 0; i < sensors; i++ {
		uid := fmt.Sprintf("/s%02d", i)
		first, second := catalog.Readings[2*i], catalog.Readings[2*i+1]
		if first.Label != "first of "+uid || second.Label != "second of "+uid {
			t.Fatalf("readings %d and %d are %q and %q, want those of %s in their order", 2*i, 2*i+1, first.Label, second.Label, uid)
		}
	}
}
