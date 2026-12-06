package plugin

import (
	"log"
	"time"
)

// keyPressResetsMinMax reports whether a key press resets the sensor's MIN/MAX.
// An active alert keeps the press for snoozing or clearing that alert.
func keyPressResetsMinMax(s *actionSettings) bool {
	return s.ResetMinMaxOnPress && s.CurrentThresholdID == ""
}

// takePendingScaleReset reports whether the tile's history must be cleared now.
// A reset is pending from the moment the source confirmed it until the first
// sample polled after that moment, so the cleared graph starts with fresh data.
func (p *Plugin) takePendingScaleReset(context string, pollTime uint64) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	resetAt, pending := p.scaleResetAfter[context]
	if !pending || pollTime <= resetAt {
		return false
	}
	delete(p.scaleResetAfter, context)
	delete(p.smoothedValues, context)
	return true
}

// tileReading is a reading a tile shows.
type tileReading struct {
	uid   string
	id    int32
	label string
}

// tileReadings are the readings the tile on a context shows: the one of a
// Reading tile, those of the slots in use of a Derived or Composite tile.
func (p *Plugin) tileReadings(t tileTarget) []tileReading {
	var out []tileReading
	switch t.action {
	case derivedAction:
		p.mu.RLock()
		if ds, ok := p.derivedSettings[t.ctx]; ok {
			for _, slot := range activeDerivedSlots(ds.SlotCount, &ds.Slots) {
				if slot.IsValid && slot.SensorUID != "" {
					out = append(out, tileReading{slot.SensorUID, slot.ReadingID, slot.ReadingLabel})
				}
			}
		}
		p.mu.RUnlock()
	case compositeAction:
		p.mu.RLock()
		if cs, ok := p.compositeSettings[t.ctx]; ok {
			for i := 0; i < cs.SlotCount && i < len(cs.Slots); i++ {
				if slot := &cs.Slots[i]; slot.IsValid && slot.SensorUID != "" {
					out = append(out, tileReading{slot.SensorUID, slot.ReadingID, slot.ReadingLabel})
				}
			}
		}
		p.mu.RUnlock()
	default:
		if s, err := p.am.getSettings(t.ctx); err == nil {
			out = append(out, tileReading{s.SensorUID, s.ReadingID, s.ReadingLabel})
		}
	}
	return out
}

func sameTileReadings(a, b []tileReading) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].uid != b[i].uid || a[i].id != b[i].id {
			return false
		}
	}
	return true
}

// resetTileScale asks the sensor source to reset the MIN/MAX of the readings
// a tile shows. What the source can do is the product-specific part: see
// sourceResetSupported and resetSourceMinMax in the product's
// reset_source file.
func (p *Plugin) resetTileScale(t tileTarget) {
	if !product.ResetSupported() {
		return
	}
	context := t.ctx
	readings := p.tileReadings(t)
	if len(readings) == 0 {
		return
	}
	p.mu.Lock()
	if p.scaleResetBusy[context] {
		p.mu.Unlock()
		return
	}
	if p.scaleResetBusy == nil {
		p.scaleResetBusy = make(map[string]bool)
	}
	p.scaleResetBusy[context] = true
	p.mu.Unlock()
	go func() {
		defer func() { p.mu.Lock(); delete(p.scaleResetBusy, context); p.mu.Unlock() }()
		for _, r := range readings {
			if err := product.ResetMinMax(p, r.uid, r.id); err != nil {
				log.Printf("Reset MIN/MAX for %s: %v", r.label, err)
				return
			}
			log.Printf("Reset MIN/MAX for %s", r.label)
		}
		if !sameTileReadings(p.tileReadings(t), readings) {
			return
		}
		p.mu.Lock()
		if p.scaleResetAfter == nil {
			p.scaleResetAfter = make(map[string]uint64)
		}
		p.scaleResetAfter[context] = uint64(time.Now().UnixNano())
		p.mu.Unlock()
	}()
}
