/*
 * keygen_seed.c: Falcon-512 key pair from a 48-byte seed with the official
 * Falcon implementation (falcon-sign.info, Falcon-impl-20211101.zip).
 *
 *   shake256_init_prng_from_seed(&rng, seed, 48);
 *   falcon_keygen_make(&rng, 9, sk, ..., pk, ..., tmp, ...);
 *
 * Reads one hex seed (96 hex chars) per stdin line, prints "pk_hex sk_hex" per line.
 * Used only to cross-check @noble/post-quantum falcon512.keygen(seed48) on public test vectors.
 */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "falcon.h"

static int hexval(int c) {
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

static void puthex(const unsigned char *b, size_t n) {
	for (size_t i = 0; i < n; i++) printf("%02x", b[i]);
}

int main(void) {
	char line[512];
	unsigned char seed[48];
	unsigned char sk[FALCON_PRIVKEY_SIZE(9)];
	unsigned char pk[FALCON_PUBKEY_SIZE(9)];
	unsigned char tmp[FALCON_TMPSIZE_KEYGEN(9)];
	while (fgets(line, sizeof line, stdin)) {
		size_t len = strcspn(line, "\r\n");
		if (len == 0) continue;
		if (len != 96) { fprintf(stderr, "seed must be 96 hex chars\n"); return 2; }
		for (int i = 0; i < 48; i++) {
			int hi = hexval(line[2 * i]), lo = hexval(line[2 * i + 1]);
			if (hi < 0 || lo < 0) { fprintf(stderr, "bad hex\n"); return 2; }
			seed[i] = (unsigned char)(hi << 4 | lo);
		}
		shake256_context rng;
		shake256_init_prng_from_seed(&rng, seed, sizeof seed);
		int r = falcon_keygen_make(&rng, 9, sk, sizeof sk, pk, sizeof pk, tmp, sizeof tmp);
		if (r != 0) { fprintf(stderr, "falcon_keygen_make error %d\n", r); return 1; }
		puthex(pk, sizeof pk);
		putchar(' ');
		puthex(sk, sizeof sk);
		putchar('\n');
	}
	return 0;
}
