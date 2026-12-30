#!/usr/bin/env python3
"""Clean and normalize bible-data/dict/en/*.json for OT 1..17 and NT 40..66.

Idempotent, reusable script supporting --dry-run (default) and --apply.
Loads explicit overrides from _build/tools/en_dict_overrides.json.
Does NOT modify bolls/KJV/ or dict/en/35.json.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DICT_DIR = os.path.join(ROOT_DIR, "dict", "en")
KJV_DIR = os.path.join(ROOT_DIR, "bolls", "KJV")
OVERRIDES_PATH = os.path.join(SCRIPT_DIR, "en_dict_overrides.json")

TARGET_BOOKS = list(range(1, 18)) + list(range(40, 67))

HTML_TAG_RE = re.compile(r"<[^>]+>")
WORD_RE = re.compile(r"[A-Za-z][A-Za-z'’\-]*")

# Common words whose translit should always equal lowercase key when not proper.
FORCE_TRANSLIT_MATCH_KEY = {
    "brethren", "departed", "gentiles", "easier", "serpents", "remained",
    "smoking", "buyeth", "lips", "bade", "gates", "wonders", "thrown",
    "desired", "goats", "watching", "respected", "increased", "letteth",
    "hang", "she", "not", "verily", "whence", "pay", "whereupon",
    "wheresoever", "casting", "even", "set", "art", "so", "nothing",
    "ought", "hinder", "he", "offering", "overthrown", "flowed",
}

# Capitalized duplicate keys that are clearly non-proper junk when lowercase exists.
DUP_CAP_ALWAYS_DROP = {
    "Gr", "Heb", "HE", "Ghost", "LORD", "LORD'S",
    "Sorrowful", "Seeing", "Fear", "Taken", "Rule", "Labour", "Desire",
}


def load_overrides() -> dict:
    with open(OVERRIDES_PATH, encoding="utf-8") as f:
        return json.load(f)


def norm_key(k: str) -> str:
    return k.replace("’", "'").strip("-'").lower()


def load_kjv_tokens(book: int) -> tuple[set[str], set[str], set[str]]:
    """Return (orig_tokens, lower_tokens, hyphen_bigrams) for a KJV book."""
    orig: set[str] = set()
    low: set[str] = set()
    bigrams: set[str] = set()
    no_hyphen: set[str] = set()

    pattern = os.path.join(KJV_DIR, str(book), "*.json")
    for path in glob.glob(pattern):
        ch_num = os.path.splitext(os.path.basename(path))[0]
        is_esther_ch10 = (book == 17 and ch_num.isdigit() and int(ch_num) == 10)
        with open(path, encoding="utf-8") as f:
            verses = json.load(f)
        for v in verses:
            # Exclude apocryphal additions in Esther 10:4-13
            if is_esther_ch10 and int(v.get("verse", 0)) >= 4:
                continue
            text = HTML_TAG_RE.sub(" ", str(v.get("text", "")))
            text = text.replace("’", "'")
            toks = [m.strip("-'") for m in WORD_RE.findall(text)]
            toks = [t for t in toks if t]
            for w in toks:
                wl = w.lower()
                orig.add(w)
                low.add(wl)
                if "-" in w:
                    no_hyphen.add(wl.replace("-", ""))
                    for part in w.split("-"):
                        if part:
                            orig.add(part)
                            low.add(part.lower())
                if wl.endswith("'s") and len(wl) > 2:
                    orig.add(w[:-2])
                    low.add(wl[:-2])
                if wl.endswith("'") and len(wl) > 1:
                    orig.add(w[:-1])
                    low.add(wl[:-1])
            for a, b in zip(toks, toks[1:]):
                bigrams.add(f"{a.rstrip(chr(39)).lower()}-{b.lower()}")

    return orig, low, bigrams | no_hyphen


def is_kjv_token(key: str, orig: set[str], low: set[str], extra: set[str]) -> bool:
    nk = norm_key(key)
    if not nk:
        return False
    if nk in low or key in orig or nk in extra:
        return True
    if nk.replace("-", "") in extra:
        return True
    # Conservative check for hyphenated words where all parts exist in KJV text
    if "-" in nk and all(part in low for part in nk.split("-") if part):
        return False
    return False


def is_proper_entry(key: str, entry: dict, not_proper: set[str]) -> bool:
    kl = key.lower()
    if kl in not_proper:
        return False
    if key in DUP_CAP_ALWAYS_DROP:
        return False
    if entry.get("proper") is True:
        return True
    pos = str(entry.get("pos", ""))
    if pos == "PROPN" or pos.startswith("PROPN/"):
        return True
    return False


def process_book(book: int, overrides: dict, apply: bool) -> dict:
    dict_path = os.path.join(DICT_DIR, f"{book}.json")
    with open(dict_path, encoding="utf-8") as f:
        data = json.load(f)

    orig_count = len(data)
    orig_toks, low_toks, extra_toks = load_kjv_tokens(book)

    global_root_fixes: dict[str, str] = overrides.get("global_root_fixes", {})
    global_multi_root: dict[str, str] = overrides.get("global_multi_root_collapse", {})
    not_proper: set[str] = {w.lower() for w in overrides.get("global_not_proper", [])}
    global_patches: list[dict] = overrides.get("global_gloss_patches", [])
    global_remove: set[str] = set(overrides.get("global_remove_keys", []))
    book_remove: set[str] = set(overrides.get("book_remove_keys", {}).get(str(book), []))
    explicit_remove = global_remove | book_remove
    book_ov: dict[str, dict] = overrides.get("book_overrides", {}).get(str(book), {})
    protected_lower = {k.lower() for k in book_ov.keys()}
    if book == 1:
        protected_lower.add("birth")

    removed_non_kjv = 0
    removed_dup_cap = 0
    norm_translit = 0
    norm_root = 0
    fixed_proper = 0
    applied_overrides = 0

    # Step 1: prune non-KJV junk entries and explicitly removed keys
    kept: dict[str, dict] = {}
    for k, entry in data.items():
        if k in explicit_remove:
            removed_non_kjv += 1
        elif k.lower() in protected_lower or is_kjv_token(k, orig_toks, low_toks, extra_toks):
            kept[k] = entry
        else:
            removed_non_kjv += 1

    # Step 2: prune duplicate capitalized keys when lowercase exists
    # If the capitalized entry is NOT a proper noun (or is in DUP_CAP_ALWAYS_DROP), drop it
    # after preserving any missing es/id/en/pt fields onto lowercase.
    final_data: dict[str, dict] = {}
    to_drop_cap: set[str] = set()
    for k, entry in kept.items():
        if k != k.lower() and k.lower() in kept:
            if k in book_ov:
                continue
            if not is_proper_entry(k, entry, not_proper):
                low_entry = kept[k.lower()]
                for fld in ("pt", "es", "id", "en"):
                    if not low_entry.get(fld) and entry.get(fld):
                        low_entry[fld] = entry[fld]
                to_drop_cap.add(k)

    for k, entry in kept.items():
        if k in to_drop_cap:
            removed_dup_cap += 1
            continue
        final_data[k] = entry

    # Step 3: normalize fields (translit, root, proper)
    for k, entry in final_data.items():
        if not isinstance(entry, dict):
            continue
        kl = k.lower()

        # 3a. proper flag cleanup for explicitly reported common words
        if kl in not_proper and not (k in book_ov and book_ov[k].get("proper") is True):
            dirty_p = False
            if entry.get("proper") is True:
                del entry["proper"]
                dirty_p = True
            pos = str(entry.get("pos", ""))
            if "PROPN" in pos:
                parts = [p for p in pos.split("/") if p and p != "PROPN"]
                if parts:
                    new_pos = "/".join(parts)
                    if new_pos != pos:
                        entry["pos"] = new_pos
                        dirty_p = True
            if dirty_p:
                fixed_proper += 1

        # 3b. root cleanup: possessive 's, truncated stems, redundant multi-root
        rt = entry.get("root")
        if isinstance(rt, str):
            new_rt = rt.replace("’", "'")
            if new_rt.endswith("'s") and len(new_rt) > 2:
                new_rt = new_rt[:-2]
            if new_rt in global_multi_root:
                new_rt = global_multi_root[new_rt]
            if new_rt.lower() in global_root_fixes:
                new_rt = global_root_fixes[new_rt.lower()]
            if new_rt != rt:
                entry["root"] = new_rt
                norm_root += 1

        # 3c. translit cleanup
        tl = entry.get("translit")
        is_prop = bool(entry.get("proper")) or str(entry.get("pos", "")).startswith("PROPN")
        if isinstance(tl, str):
            new_tl = tl
            if kl in FORCE_TRANSLIT_MATCH_KEY and not is_prop:
                new_tl = kl
            elif not is_prop and k == kl and tl != tl.lower():
                new_tl = tl.lower()
            if new_tl != tl:
                entry["translit"] = new_tl
                norm_translit += 1

    # Step 4: apply global conditional gloss patches
    for patch in global_patches:
        pk = patch["key"]
        if pk not in final_data:
            continue
        entry = final_data[pk]
        fld = patch.get("if_field")
        val = str(entry.get(fld, "")) if fld else ""
        matched = False
        if "equals" in patch and val == patch["equals"]:
            matched = True
        elif "contains" in patch and patch["contains"] in val:
            matched = True
        if matched:
            dirty = False
            for f_name, f_val in patch.get("set", {}).items():
                if f_val is None:
                    if f_name in entry:
                        del entry[f_name]
                        dirty = True
                elif entry.get(f_name) != f_val:
                    entry[f_name] = f_val
                    dirty = True
            if dirty:
                applied_overrides += 1

    # Step 5: apply book-specific overrides
    for ok, fields in book_ov.items():
        if ok not in final_data:
            continue
        entry = final_data[ok]
        dirty = False
        for f_name, f_val in fields.items():
            if f_val is None:
                if f_name in entry:
                    del entry[f_name]
                    dirty = True
            elif entry.get(f_name) != f_val:
                entry[f_name] = f_val
                dirty = True
        if dirty:
            applied_overrides += 1

    # Coverage check (lowercase tokens in dict vs lowercase tokens in KJV)
    final_lower = {k.lower().replace("’", "'").strip("-'") for k in final_data.keys()}
    dict_hits = len(final_lower & low_toks)
    kjv_total = len(low_toks)

    changed = any([
        removed_non_kjv, removed_dup_cap, norm_translit,
        norm_root, fixed_proper, applied_overrides,
    ])

    if apply and changed:
        with open(dict_path, "w", encoding="utf-8") as f:
            json.dump(final_data, f, ensure_ascii=False, indent=2)
            f.write("\n")
        # Immediate JSON validation
        with open(dict_path, encoding="utf-8") as f:
            _ = json.load(f)

    return {
        "book": book,
        "orig": orig_count,
        "final": len(final_data),
        "rm_non_kjv": removed_non_kjv,
        "rm_dup_cap": removed_dup_cap,
        "norm_tl": norm_translit,
        "norm_rt": norm_root,
        "fix_prop": fixed_proper,
        "overrides": applied_overrides,
        "cov_hits": dict_hits,
        "cov_total": kjv_total,
        "changed": changed,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Clean EN dictionary files against KJV.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Report changes without writing files (default).")
    mode.add_argument("--apply", action="store_true", help="Write changes to dict/en/*.json and validate JSON.")
    parser.add_argument("--books", type=str, default="", help="Optional comma-separated book numbers (default: 1..13,40..66).")
    args = parser.parse_args()

    apply = args.apply
    if args.books:
        books = [int(x.strip()) for x in args.books.split(",") if x.strip()]
    else:
        books = TARGET_BOOKS

    overrides = load_overrides()

    print(
        f"{'bk':>3} {'orig':>5} {'final':>5} {'-nonKJV':>7} {'-dupCap':>7} "
        f"{'tl':>4} {'rt':>4} {'prop':>4} {'ov':>3} {'KJV cov':>11}"
    )
    print("-" * 68)

    totals = {
        "orig": 0, "final": 0, "rm_non_kjv": 0, "rm_dup_cap": 0,
        "norm_tl": 0, "norm_rt": 0, "fix_prop": 0, "overrides": 0,
        "files_changed": 0,
    }

    for b in books:
        res = process_book(b, overrides, apply=apply)
        pct = (100.0 * res["cov_hits"] / res["cov_total"]) if res["cov_total"] else 100.0
        print(
            f"{res['book']:>3} {res['orig']:>5} {res['final']:>5} {res['rm_non_kjv']:>7} "
            f"{res['rm_dup_cap']:>7} {res['norm_tl']:>4} {res['norm_rt']:>4} "
            f"{res['fix_prop']:>4} {res['overrides']:>3} {res['cov_hits']:>4}/{res['cov_total']:<4} ({pct:4.1f}%)"
        )
        for k in ("orig", "final", "rm_non_kjv", "rm_dup_cap", "norm_tl", "norm_rt", "fix_prop", "overrides"):
            totals[k] += res[k]
        if res["changed"]:
            totals["files_changed"] += 1

    print("-" * 68)
    print(
        f"TOT {totals['orig']:>5} {totals['final']:>5} {totals['rm_non_kjv']:>7} "
        f"{totals['rm_dup_cap']:>7} {totals['norm_tl']:>4} {totals['norm_rt']:>4} "
        f"{totals['fix_prop']:>4} {totals['overrides']:>3} "
        f"files_changed={totals['files_changed']} mode={'APPLY' if apply else 'DRY-RUN'}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
