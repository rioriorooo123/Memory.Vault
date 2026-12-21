# Security policy

Experimental software; use synthetic data only until independently reviewed. Do not submit private archives, passphrases or keys in public issues. Report vulnerabilities through GitHub private vulnerability reporting if enabled; otherwise open a non-sensitive issue requesting a private reporting channel.

## Threat model and limitations

The application is intended to run from a trusted local checkout on localhost. It does not defend against a compromised browser, malicious extensions, operating system malware, or modified source files. Plaintext is held in browser memory during use; clearing the session is not secure memory erasure. Existing backups remain unchanged after deletion. Password loss means backup loss. Weak passphrases remain vulnerable to offline guessing.

## Preliminary developer review (not independent)

- AES-256-GCM via Web Crypto; random 96-bit IV and 128-bit salt; PBKDF2-SHA256 with 600,000 iterations. Version metadata is authenticated. Wrong-password and ciphertext-tamper tests exist.
- Imported text is rendered using textContent, not HTML. CSP restricts scripts/styles to same origin and prohibits network connections via connect-src.
- Input and decompression limits exist, but parsing and merging are in-memory and aggregate imports can consume substantial RAM.
- Backup metadata validation and malformed archive handling need expanded fuzz testing. Browser extensions and local server integrity are outside the threat model.
- No automatic storage or telemetry; no promise of secure deletion, anonymity or production-grade protection.
- Independent review remains outstanding. Do not interpret passing unit tests or this developer review as a security certification.

Before production use: independent cryptographic and browser review, aggregate memory limits, fuzzing, cross-browser testing, dependency and release integrity review, and explicit data-retention documentation.
