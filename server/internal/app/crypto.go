package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
)

func deriveKeys(secret string) (enc, mac []byte, err error) {
	enc, err = hkdf.Key(sha256.New, []byte(secret), []byte("carousel-studio"), "token-encryption-v1", 32)
	if err != nil {
		return nil, nil, err
	}
	mac, err = hkdf.Key(sha256.New, []byte(secret), []byte("carousel-studio"), "mac-v1", 32)
	return enc, mac, err
}

// encrypt seals plaintext with AES-256-GCM; output is nonce||ciphertext.
func (a *App) encrypt(plaintext string) ([]byte, error) {
	block, err := aes.NewCipher(a.encKey)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, []byte(plaintext), []byte("google-token")), nil
}

func (a *App) decrypt(sealed []byte) (string, error) {
	block, err := aes.NewCipher(a.encKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(sealed) < gcm.NonceSize() {
		return "", errors.New("ciphertext too short")
	}
	pt, err := gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte("google-token"))
	return string(pt), err
}

func (a *App) sign(parts ...string) string {
	m := hmac.New(sha256.New, a.macKey)
	for _, p := range parts {
		m.Write([]byte(p))
		m.Write([]byte{0})
	}
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// csrfToken is bound to the session: HMAC(macKey, "csrf", sessionHash).
func (a *App) csrfToken(sessionHash string) string { return a.sign("csrf", sessionHash) }

func hashToken(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}
