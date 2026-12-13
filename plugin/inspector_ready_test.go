package plugin

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// An inspector is out of sight until it has everything it opens with, so the
// plugin says when it has sent the last of it. That message is the last one an
// inspector gets when it connects: on a key and on a dial page, for a tile
// with a source and for one whose source is out, for the dial itself and for
// the Settings tile.

// inspectorMessages are the payloads an inspector on ctx was sent, those of a
// dial page taken out of the message of its dial.
func inspectorMessages(t *testing.T, events []sdEvent, ctx string) []map[string]json.RawMessage {
	t.Helper()
	dialCtx, pageID, onPage := splitDialPageContext(ctx)
	var out []map[string]json.RawMessage
	for _, ev := range events {
		if ev.Event != "sendToPropertyInspector" {
			continue
		}
		if onPage {
			if ev.Context != dialCtx || ev.Payload.DialPage == nil {
				continue
			}
			var msg struct {
				PageID  string                     `json:"pageId"`
				Event   string                     `json:"event"`
				Payload map[string]json.RawMessage `json:"payload"`
			}
			if err := json.Unmarshal(ev.Payload.DialPage, &msg); err != nil {
				t.Fatal(err)
			}
			if msg.PageID == pageID && msg.Event == "sendToPropertyInspector" {
				out = append(out, msg.Payload)
			}
			continue
		}
		if ev.Context != ctx || ev.Payload.DialPage != nil {
			continue
		}
		out = append(out, map[string]json.RawMessage{"inspectorReady": json.RawMessage(map[bool]string{true: "true", false: "false"}[ev.Payload.InspectorReady])})
	}
	return out
}

var errSourceOut = errors.New("the source is out")

func wantReadyLast(t *testing.T, what string, msgs []map[string]json.RawMessage) {
	t.Helper()
	if len(msgs) < 2 {
		t.Fatalf("%s: the inspector got %d messages, want what it opens with and then inspectorReady", what, len(msgs))
	}
	for i, m := range msgs {
		ready := string(m["inspectorReady"]) == "true"
		if last := i == len(msgs)-1; ready != last {
			t.Fatalf("%s: message %d of %d has inspectorReady %v, want it on the last message only", what, i+1, len(msgs), ready)
		}
	}
}

func TestInspectorIsToldWhenItHasEverything(t *testing.T) {
	connect := func(f *parityFixture, action, ctx string) []map[string]json.RawMessage {
		f.rec.take()
		if dialCtx, pageID, ok := splitDialPageContext(ctx); ok {
			f.p.handleDialPageMessage(dialCtx, parityRaw(f.t, map[string]interface{}{
				"pageId": pageID, "event": "sendToPlugin",
				"payload": map[string]interface{}{"property_inspector": "propertyInspectorConnected"},
			}))
		} else {
			f.p.OnPropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: action, Context: ctx})
		}
		return inspectorMessages(f.t, f.rec.take(), ctx)
	}
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name+"/key", func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, nil))
			wantReadyLast(t, "a "+kind.name+" tile on a key", connect(f, kind.action(), "k"))
		})
		t.Run(kind.name+"/key/source out", func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, nil))
			f.hw.sensorsErr = errSourceOut
			wantReadyLast(t, "a "+kind.name+" tile on a key whose source is out", connect(f, kind.action(), "k"))
		})
		t.Run(kind.name+"/page", func(t *testing.T) {
			f := newParityFixture(t)
			ctx := f.showPage(kind, "dl", kind.settings(nil, nil))
			wantReadyLast(t, "a "+kind.name+" tile on a dial page", connect(f, kind.action(), ctx))
			wantReadyLast(t, "the dial of a "+kind.name+" page", connect(f, dialAction, "dl"))
		})
	}
	t.Run("settings", func(t *testing.T) {
		f := newParityFixture(t)
		f.p.globalSettings.PollInterval = 1000
		// The Settings inspector connects with settingsConnected.
		f.rec.take()
		f.p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: settingsAction, Context: "s", Payload: parityRaw(t, map[string]interface{}{"settingsConnected": true})})
		wantReadyLast(t, "the Settings tile", inspectorMessages(t, f.rec.take(), "s"))
	})
}
