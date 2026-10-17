package imaging

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

func makeJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 100, 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// withExif inserts an APP1 segment containing orientation and a GPS IFD pointer.
func withExif(jpg []byte, orientation uint16) []byte {
	tiff := []byte("MM\x00\x2a\x00\x00\x00\x08")
	ifd := make([]byte, 2+2*12+4)
	binary.BigEndian.PutUint16(ifd, 2)
	e := ifd[2:]
	binary.BigEndian.PutUint16(e[0:], 0x0112)
	binary.BigEndian.PutUint16(e[2:], 3)
	binary.BigEndian.PutUint32(e[4:], 1)
	binary.BigEndian.PutUint16(e[8:], orientation)
	e = ifd[14:]
	binary.BigEndian.PutUint16(e[0:], 0x8825) // GPSInfo
	binary.BigEndian.PutUint16(e[2:], 4)
	binary.BigEndian.PutUint32(e[4:], 1)
	binary.BigEndian.PutUint32(e[8:], 0)
	payload := append([]byte("Exif\x00\x00"), append(tiff, ifd...)...)
	seg := []byte{0xFF, 0xE1, 0, 0}
	binary.BigEndian.PutUint16(seg[2:], uint16(len(payload)+2))
	seg = append(seg, payload...)
	out := append([]byte{}, jpg[:2]...)
	out = append(out, seg...)
	return append(out, jpg[2:]...)
}

func TestNormalizeOrientationAndStrip(t *testing.T) {
	src := withExif(makeJPEG(t, 40, 20), 6)
	if got := jpegOrientation(src); got != 6 {
		t.Fatalf("orientation = %d", got)
	}
	res, err := Normalize(src)
	if err != nil {
		t.Fatal(err)
	}
	if res.Width != 20 || res.Height != 40 {
		t.Fatalf("dims = %dx%d, want 20x40", res.Width, res.Height)
	}
	if bytes.Contains(res.JPEG, []byte("Exif")) {
		t.Fatal("EXIF not stripped")
	}
}

func TestNormalizeDownscale(t *testing.T) {
	res, err := Normalize(makeJPEG(t, 5000, 2500))
	if err != nil {
		t.Fatal(err)
	}
	if res.Width != 4096 || res.Height != 2048 {
		t.Fatalf("dims = %dx%d", res.Width, res.Height)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(res.Thumb))
	if err != nil || cfg.Width != 512 {
		t.Fatalf("thumb %v %v", cfg, err)
	}
}

func TestSniffHEIC(t *testing.T) {
	b := []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00")
	if _, err := Normalize(b); err != ErrHEIC {
		t.Fatalf("err = %v", err)
	}
}
