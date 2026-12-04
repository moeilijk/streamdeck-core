package hwsensorsservice

import (
	"testing"

	"github.com/moeilijk/streamdeck-core/service/proto"
	"google.golang.org/grpc"
)

type categorySensor struct{ id, name, category string }

func (s categorySensor) ID() string       { return s.id }
func (s categorySensor) Name() string     { return s.name }
func (s categorySensor) SourceID() string { return "" }
func (s categorySensor) Category() string { return s.category }

type categoryService struct{ sensors []Sensor }

func (categoryService) PollTime() (uint64, error)                     { return 0, nil }
func (s categoryService) Sensors() ([]Sensor, error)                  { return s.sensors, nil }
func (categoryService) ReadingsForSensorID(string) ([]Reading, error) { return nil, nil }
func (categoryService) Sources() ([]Source, error)                    { return nil, nil }

// sensorStream collects what the server sends.
type sensorStream struct {
	grpc.ServerStream
	sent []*proto.Sensor
}

func (s *sensorStream) Send(sensor *proto.Sensor) error {
	s.sent = append(s.sent, sensor)
	return nil
}

// The category a bridge gives a sensor reaches the plugin on the other side
// of the gRPC connection, and a sensor without one arrives without one.
func TestSensorCategoryCrossesGRPC(t *testing.T) {
	server := &GRPCServer{Impl: categoryService{sensors: []Sensor{
		categorySensor{"/motherboard", "Gigabyte X870E AORUS ELITE WIFI7", "motherboard"},
		categorySensor{"/battery/0", "Battery", ""},
	}}}
	stream := &sensorStream{}
	if err := server.Sensors(nil, stream); err != nil {
		t.Fatal(err)
	}
	if len(stream.sent) != 2 {
		t.Fatalf("expected 2 sensors, got %d", len(stream.sent))
	}
	want := []string{"motherboard", ""}
	for i, sent := range stream.sent {
		// What the client makes of the message it receives.
		var received Sensor = &sensor{sent}
		if got := received.Category(); got != want[i] {
			t.Errorf("%s: expected category %q, got %q", received.ID(), want[i], got)
		}
	}
}
