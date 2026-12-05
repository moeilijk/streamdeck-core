package streamdeck

import "testing"

type takeAll struct {
	images, settings, titles, inspector []string
}

func (r *takeAll) RedirectImage(context string, png []byte) bool {
	r.images = append(r.images, context)
	return context == "own"
}
func (r *takeAll) RedirectSettings(context string, payload interface{}) bool {
	r.settings = append(r.settings, context)
	return context == "own"
}
func (r *takeAll) RedirectTitle(context, title string) bool {
	r.titles = append(r.titles, context)
	return context == "own"
}
func (r *takeAll) RedirectToPropertyInspector(action, context string, payload interface{}) bool {
	r.inspector = append(r.inspector, context)
	return context == "own"
}

// What the plugin sends to a context of its own goes to the redirect and not
// to Stream Deck: there is no connection here, so a send that went through
// would fail on it.
func TestRedirectTakesMessagesForOwnContexts(t *testing.T) {
	sd := NewStreamDeck("0", "uuid", "register", "")
	r := &takeAll{}
	sd.SetRedirect(r)

	if err := sd.SetImage("own", []byte("png")); err != nil {
		t.Fatalf("SetImage: %v", err)
	}
	if err := sd.SetSettings("own", map[string]int{"a": 1}); err != nil {
		t.Fatalf("SetSettings: %v", err)
	}
	if err := sd.SetTitle("own", "t"); err != nil {
		t.Fatalf("SetTitle: %v", err)
	}
	if err := sd.SendToPropertyInspector("action", "own", nil); err != nil {
		t.Fatalf("SendToPropertyInspector: %v", err)
	}
	if len(r.images) != 1 || len(r.settings) != 1 || len(r.titles) != 1 || len(r.inspector) != 1 {
		t.Fatalf("redirect saw images=%v settings=%v titles=%v inspector=%v", r.images, r.settings, r.titles, r.inspector)
	}
}
