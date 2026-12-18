package plugin

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/moeilijk/streamdeck-core/graph"
	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck"
	"github.com/moeilijk/streamdeck-core/streamdeck/sdtest"
)

// benchHW is a machine of twenty sensors with sixteen readings each, about
// what a desktop reports.
type benchHW struct{ valueHW }

type benchSensor struct{ id, name string }

func (s benchSensor) ID() string       { return s.id }
func (s benchSensor) Name() string     { return s.name }
func (s benchSensor) SourceID() string { return "" }
func (s benchSensor) Category() string { return "" }

func (h *benchHW) PollTime() (uint64, error) { return uint64(time.Now().UnixNano()), nil }

func (h *benchHW) Sources() ([]hwsensorsservice.Source, error) {
	return []hwsensorsservice.Source{
		stubSource{id: hwsensorsservice.LocalSourceID, pollTime: uint64(time.Now().UnixNano()), available: true},
	}, nil
}

func (h *benchHW) Sensors() ([]hwsensorsservice.Sensor, error) {
	out := make([]hwsensorsservice.Sensor, 0, 20)
	for i := 0; i < 20; i++ {
		out = append(out, benchSensor{id: fmt.Sprintf("/bench/%d", i), name: fmt.Sprintf("Sensor %d", i)})
	}
	return out, nil
}

func (h *benchHW) ReadingsForSensorID(string) ([]hwsensorsservice.Reading, error) {
	out := make([]hwsensorsservice.Reading, 0, 16)
	for i := int32(1); i <= 16; i++ {
		out = append(out, valueReading{stubReading{id: i, typ: "Load", typeName: "Load", label: fmt.Sprintf("CPU Core #%d", i), unit: "%"}, float64(i * 5)})
	}
	return out, nil
}

func benchDeckTB(b testing.TB) (*TestDeck, *sdtest.Recorder) {
	b.Helper()
	ttf, err := os.ReadFile("../pi/DejaVuSans-Bold.ttf")
	if err != nil {
		b.Fatalf("read plugin font: %v", err)
	}
	graph.GetSharedFontFaceManager().SetFontData(ttf)
	rec := sdtest.NewRecorder(b)
	d, err := NewTestDeck(rec.SD(), time.Second, "")
	if err != nil {
		b.Fatal(err)
	}
	d.SetBackend(&testBackend{hw: &benchHW{}})
	return d, rec
}

const benchReading = `{"sensorUid":"/bench/0","readingId":"3","readingLabel":"CPU Core #3","isValid":true,"min":0,"max":100,"graphMode":"both","graphHeightPct":100,"graphLineThickness":4,"showTitleInGraph":true,"titleColor":"#b7b7b7","titleFontSize":10.5}`

// One pass of a Reading tile: the reading, the graph, the image, the message.
func BenchmarkReadingTile(b *testing.B) {
	d, rec := benchDeckTB(b)
	if _, err := d.ShowTile(ReadingTile, "r", benchReading); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d.InvalidateSources()
		d.Render("r")
		if i%256 == 255 {
			rec.Take()
		}
	}
}

func BenchmarkCompositeTile(b *testing.B) {
	d, rec := benchDeckTB(b)
	slot := `{"sensorUid":"/bench/0","readingId":"%d","readingLabel":"CPU Core","isValid":true,"min":0,"max":100}`
	stored := fmt.Sprintf(`{"mode":"graph","slotCount":3,"slots":[%s,%s,%s,{}]}`, fmt.Sprintf(slot, 1), fmt.Sprintf(slot, 2), fmt.Sprintf(slot, 3))
	if _, err := d.ShowTile(CompositeTile, "c", stored); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d.InvalidateSources()
		d.Render("c")
		if i%256 == 255 {
			rec.Take()
		}
	}
}

func BenchmarkDerivedTile(b *testing.B) {
	d, rec := benchDeckTB(b)
	slot := `{"sensorUid":"/bench/0","readingId":"%d","isValid":true}`
	stored := fmt.Sprintf(`{"formula":"average","slotCount":2,"slots":[%s,%s,{},{},{},{},{},{}],"min":0,"max":100}`, fmt.Sprintf(slot, 1), fmt.Sprintf(slot, 2))
	if _, err := d.ShowTile(DerivedTile, "d", stored); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d.InvalidateSources()
		d.Render("d")
		if i%256 == 255 {
			rec.Take()
		}
	}
}

// What the plugin does when the inspector of a Reading tile connects.
func BenchmarkOpenReadingInspector(b *testing.B) {
	d, rec := benchDeckTB(b)
	if _, err := d.ShowTile(ReadingTile, "r", benchReading); err != nil {
		b.Fatal(err)
	}
	payload := json.RawMessage(`{"property_inspector":"propertyInspectorConnected"}`)
	ev := &streamdeck.EvSendToPlugin{Action: readingAction, Context: "r", Payload: &payload}
	p := d.Plugin()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		p.OnPropertyInspectorConnected(ev)
		if i%64 == 63 {
			rec.Take()
		}
	}
}
