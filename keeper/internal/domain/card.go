package domain

// MaxCardLen is the longest message card a campaign can have (the realm's
// SetCardLength bound).
const MaxCardLen = 4096

// ValidCard reports whether card is what the web app writes: base64url
// without padding, right-padded with ".", at most MaxCardLen chars. The
// realm stores cards as given, so anything else (e.g. invalid UTF-8 from a
// creator calling the realm directly) is dropped before it reaches clients.
func ValidCard(card string) bool {
	if len(card) > MaxCardLen {
		return false
	}

	for i := 0; i < len(card); i++ {
		switch c := card[i]; {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-', c == '_', c == '.':
		default:
			return false
		}
	}

	return true
}
