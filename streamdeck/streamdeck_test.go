package streamdeck

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"testing"
)

// sentImage is the data URL in the setImage message of an image.
func sentImage(t *testing.T, png []byte) string {
	t.Helper()
	var ev evSetImage
	if err := json.Unmarshal(appendSetImage(nil, "ctx", png), &ev); err != nil {
		t.Fatalf("setImage message is not JSON: %v", err)
	}
	return ev.Payload.Image
}

// The setImage message is written by hand, for speed. It is byte for byte
// what json.Marshal makes of the event, also for a context with characters
// JSON escapes and for images of every length modulo three.
func TestSetImageMessageIsTheMarshalledEvent(t *testing.T) {
	for _, context := range []string{"6ac55bb452b09de2e3a35e8eabcd9a2b", "", `a"b\c<d>&é` + "\n\u2028"} {
		for n := 0; n < 8; n++ {
			png := bytes.Repeat([]byte{0x89, 'P', 0xff}, 5)[:n]
			want, err := json.Marshal(evSetImage{Event: "setImage", Context: context, Payload: evSetImagePayload{
				Image: "data:image/png;base64," + base64.StdEncoding.EncodeToString(png),
			}})
			if err != nil {
				t.Fatal(err)
			}
			if got := appendSetImage(nil, context, png); !bytes.Equal(got, want) {
				t.Errorf("context %q, %d bytes:\n got %s\nwant %s", context, n, got, want)
			}
		}
	}
}

// A second image reuses the buffer of the first and holds nothing of it.
func TestSetImageMessageReusesItsBuffer(t *testing.T) {
	buf := appendSetImage(nil, "first", bytes.Repeat([]byte{1}, 300))
	second := appendSetImage(buf[:0], "second", []byte{2})
	want := appendSetImage(nil, "second", []byte{2})
	if !bytes.Equal(second, want) {
		t.Fatalf("got %s, want %s", second, want)
	}
}

// openDeckBase64Re mirrors OpenDeck's frontend validation
// (src/lib/rendererHelper.ts getImage). If the base64 payload does not start
// immediately after "base64," (capture group 2 empty), OpenDeck silently
// replaces the image with the action's default icon — the tile then never
// shows sensor data there (lhm-streamdeck #74, hwinfo-streamdeck PR #130).
var openDeckBase64Re = regexp.MustCompile(`^data:image/(apng|avif|gif|jpeg|png|svg\+xml|webp|bmp|x-icon|tiff);base64,([A-Za-z0-9+/]+={0,2})?`)

func TestSetImageDataURLAcceptedByStrictHosts(t *testing.T) {
	url := sentImage(t, []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})

	m := openDeckBase64Re.FindStringSubmatch(url)
	if m == nil {
		t.Fatalf("data URL %q does not match the strict base64 regex at all", url)
	}
	if m[2] == "" {
		t.Fatalf("data URL %q matches with empty base64 group: strict hosts fall back to the default image", url)
	}
}

func TestSetImageDataURLHasNoWhitespace(t *testing.T) {
	url := sentImage(t, []byte("x"))
	if regexp.MustCompile(`\s`).MatchString(url) {
		t.Fatalf("data URL %q contains whitespace", url)
	}
}
