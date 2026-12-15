"""Recompute the 48-byte pqhd outputs of the Starknet vectors with the pqhd Python reference.

usage: python -I test/falcon-ref/pqhd_ref_check.py <folder with pqhd.py, english.txt, registry.json> test/vectors/pqhd-starknet-falcon.json
The three files come from github.com/pqdh/pqhd (reference/python/, registry/registry.json).
Uses only the reference's low-level steps (bip39_seed, bip85_entropy, drng); its derive()
refuses reserved scheme 400 by design.
"""
import importlib.util
import json
import os
import sys

ref_dir, vec_path = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("pqhd_ref", os.path.join(ref_dir, "pqhd.py"))
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)

vec = json.load(open(vec_path, encoding="utf-8"))
ok = 0
for c in vec["cases"]:
    seed = ref.bip39_seed(c["mnemonic"], c["passphrase"])
    ent = ref.bip85_entropy(seed, ref.path(int(c["coin_type"]), vec["scheme"], int(c["account"]), int(c["index"])))
    out = ref.drng(ent, 48)
    match = seed.hex() == c["seed"] and ent.hex() == c["bip85_entropy"] and out.hex() == c["output"]
    ok += match
    print("ok  " if match else "FAIL", c["path"], repr(c["passphrase"]))
try:
    ref.scheme(ref.load_registry(os.path.join(ref_dir, "registry.json")), 400)
    print("reference derive() accepts scheme 400")
except Exception as e:  # expected: reserved
    print("reference derive() refuses scheme 400:", e)
print(f"{ok}/{len(vec['cases'])} match")
