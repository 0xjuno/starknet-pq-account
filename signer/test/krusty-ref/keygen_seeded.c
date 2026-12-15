/*
 * keygen_seeded.c: FN-DSA-512 key pair from a 32-byte seed with Thomas Pornin's C implementation
 * (github.com/pornin/c-fn-dsa): fndsa_keygen_seeded(9, seed, 32, sk, vk).
 *
 * Reads one hex seed (64 hex chars) per stdin line. The FN-DSA verifying key carries h in the NTT
 * domain, packed little-endian 14 bits per value; this program takes it back to coefficients with
 * c-fn-dsa's own inverse NTT and prints it as a round-3 Falcon public key (0x09 || 512 x 14 bits,
 * most significant bit first, 897 bytes, hex), the input falcon_adapter.mjs expects.
 * Used to reproduce the Krusty KMS Falcon-512 derivation, whose key generation is the Rust crate
 * fn-dsa-kgen 0.4.0. c-fn-dsa is the same author's C version of that crate (its README says it
 * reproduces the same test vectors), so this step cross-checks two code bases by one author.
 */
#include <stdio.h>
#include <string.h>
#include "fndsa.h"
#include "inner.h"

static int hexval(int c) {
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

int main(void) {
	char line[256];
	unsigned char seed[32];
	unsigned char sk[FNDSA_SIGN_KEY_SIZE(9)];
	unsigned char vk[FNDSA_VRFY_KEY_SIZE(9)];
	uint16_t h[512];
	unsigned char pk[897];
	while (fgets(line, sizeof line, stdin)) {
		size_t len = strcspn(line, "\r\n");
		if (len == 0) continue;
		if (len != 64) { fprintf(stderr, "seed must be 64 hex chars\n"); return 2; }
		for (int i = 0; i < 32; i++) {
			int hi = hexval(line[2 * i]), lo = hexval(line[2 * i + 1]);
			if (hi < 0 || lo < 0) { fprintf(stderr, "bad hex\n"); return 2; }
			seed[i] = (unsigned char)(hi << 4 | lo);
		}
		fndsa_keygen_seeded(9, seed, sizeof seed, sk, vk);
		if (vk[0] != 0x09 || mqpoly_decode(9, vk + 1, h) != sizeof vk - 1) {
			fprintf(stderr, "unexpected verifying key\n");
			return 1;
		}
		mqpoly_ext_to_int(9, h);
		mqpoly_ntt_to_int(9, h);
		mqpoly_int_to_ext(9, h);
		/* round-3 Falcon public key encoding: header 0x09, then 14 bits per coefficient, MSB first */
		memset(pk, 0, sizeof pk);
		pk[0] = 0x09;
		size_t bit = 8;
		for (int i = 0; i < 512; i++) {
			for (int b = 13; b >= 0; b--, bit++) {
				if ((h[i] >> b) & 1) pk[bit >> 3] |= (unsigned char)(0x80 >> (bit & 7));
			}
		}
		for (size_t i = 0; i < sizeof pk; i++) printf("%02x", pk[i]);
		putchar('\n');
	}
	return 0;
}
