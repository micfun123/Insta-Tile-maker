// Package imaging normalizes uploaded photos into the stored working-copy
// format: EXIF orientation applied, long edge <= MaxEdge, sRGB JPEG with all
// metadata (including GPS) stripped, plus a small thumbnail.
package imaging

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	MaxEdge     = 4096
	ThumbEdge   = 512
	maxPixels   = 120_000_000 // refuse decompression bombs
	jpegQuality = 90
)

var (
	ErrHEIC        = errors.New("HEIC/HEIF must be converted to JPEG in the browser before upload")
	ErrUnsupported = errors.New("unsupported image type (accepts JPEG, PNG, WebP)")
	ErrTooLarge    = errors.New("image dimensions too large")
)

type Result struct {
	JPEG   []byte
	Thumb  []byte
	Width  int
	Height int
}

// Sniff returns "jpeg", "png", "webp", "heic" or "".
func Sniff(b []byte) string {
	switch {
	case len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF:
		return "jpeg"
	case len(b) >= 8 && string(b[:8]) == "\x89PNG\r\n\x1a\n":
		return "png"
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return "webp"
	case len(b) >= 12 && string(b[4:8]) == "ftyp":
		switch string(b[8:12]) {
		case "heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "avif":
			return "heic"
		}
	}
	return ""
}

// Normalize decodes, orients, downsizes and re-encodes an image.
func Normalize(data []byte) (*Result, error) {
	kind := Sniff(data)
	switch kind {
	case "heic":
		return nil, ErrHEIC
	case "":
		return nil, ErrUnsupported
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnsupported, err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > maxPixels {
		return nil, ErrTooLarge
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnsupported, err)
	}
	orientation := 1
	if kind == "jpeg" {
		orientation = jpegOrientation(data)
	}

	// Flatten onto white (drops alpha) into RGBA, then apply orientation.
	b := src.Bounds()
	flat := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, b.Min, draw.Over)
	img := orient(flat, orientation)

	img = fit(img, MaxEdge, draw.CatmullRom)
	main, err := encode(img)
	if err != nil {
		return nil, err
	}
	thumb, err := encode(fit(img, ThumbEdge, draw.BiLinear))
	if err != nil {
		return nil, err
	}
	return &Result{JPEG: main, Thumb: thumb, Width: img.Bounds().Dx(), Height: img.Bounds().Dy()}, nil
}

func encode(img image.Image) ([]byte, error) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: jpegQuality}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// fit scales img down so its long edge is at most edge.
func fit(img *image.RGBA, edge int, k draw.Interpolator) *image.RGBA {
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	if w <= edge && h <= edge {
		return img
	}
	nw, nh := edge, edge
	if w >= h {
		nh = max(1, h*edge/w)
	} else {
		nw = max(1, w*edge/h)
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	k.Scale(dst, dst.Bounds(), img, img.Bounds(), draw.Src, nil)
	return dst
}

// orient applies an EXIF orientation value to img.
func orient(img *image.RGBA, o int) *image.RGBA {
	if o <= 1 || o > 8 {
		return img
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2: // mirror horizontal
				dx, dy = w-1-x, y
			case 3: // rotate 180
				dx, dy = w-1-x, h-1-y
			case 4: // mirror vertical
				dx, dy = x, h-1-y
			case 5: // transpose
				dx, dy = y, x
			case 6: // rotate 90 CW
				dx, dy = h-1-y, x
			case 7: // transverse
				dx, dy = h-1-y, w-1-x
			case 8: // rotate 90 CCW
				dx, dy = y, w-1-x
			}
			si := y*img.Stride + x*4
			di := dy*dst.Stride + dx*4
			copy(dst.Pix[di:di+4], img.Pix[si:si+4])
		}
	}
	return dst
}
