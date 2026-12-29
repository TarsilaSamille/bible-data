#!/usr/bin/env python3
"""Reusable QA fix script for bible-data/dict/en/*.json.

Addresses ERR-833, ERR-834, ERR-835, ERR-836, ERR-838, ERR-839, ERR-840, and ERR-841:
- Common misleading PT glosses across all dict/en/*.json (ERR-838)
- Book-specific PT/ES/ID/EN/root/translit/POS fixes in Matthew (40), Mark (41), and Luke (42)
- Proper noun capitalization and possessive root cleanup
- Lowercase translit normalization for common words
"""
import glob
import json
import os

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "dict", "en"))

# Common ERR-838 fixes applied across all books
def fix_common(book_num: int, data: dict) -> int:
    changed = 0

    def update(key: str, fields: dict, pop_keys: tuple = ()):
        nonlocal changed
        if key not in data:
            return
        entry = data[key]
        dirty = False
        for k, v in fields.items():
            if entry.get(k) != v:
                entry[k] = v
                dirty = True
        for k in pop_keys:
            if k in entry:
                del entry[k]
                dirty = True
        if dirty:
            changed += 1

    if "herd" in data and data["herd"].get("pt") == "gado; rebanho de bois":
        update("herd", {"pt": "rebanho; manada"})

    for k in ("no", "No"):
        if k in data and "Nô" in str(data[k].get("pt", "")):
            pos = str(data[k].get("pos", "")).replace("/PROPN", "").replace("PROPN/", "")
            update(k, {"pt": "não; nenhum", "pos": pos}, pop_keys=("proper",))

    if "will" in data and str(data["will"].get("pt", "")).startswith("vontade; desejo; querer"):
        update("will", {"pt": "querer; quero; vontade; desejo"})

    if "sin" in data and ("Sim" in str(data["sin"].get("pt", "")) or data["sin"].get("proper")):
        pos = str(data["sin"].get("pos", "")).replace("/PROPN", "").replace("PROPN/", "")
        update("sin", {"pt": "pecado; pecar", "pos": pos}, pop_keys=("proper",))

    if "Sin" in data and book_num >= 40 and ("Sim" in str(data["Sin"].get("pt", "")) or "Pelúsio" in str(data["Sin"].get("pt", ""))):
        pos = str(data["Sin"].get("pos", "")).replace("/PROPN", "").replace("PROPN/", "")
        update("Sin", {"pt": "pecado; pecar", "pos": pos}, pop_keys=("proper",))

    if "philippi" in data and data["philippi"].get("pt") == "Filipe; Filipos":
        update("philippi", {"pt": "Filipos"})

    if "ones" in data and "filhotes" in str(data["ones"].get("pt", "")):
        update("ones", {"pt": "os; uns"})

    if "young" in data and book_num >= 40 and "filhotes" in str(data["young"].get("pt", "")):
        update("young", {"pt": "jovem; novo; pequeno"})

    if "sign" in data and data["sign"].get("pt") == "sinal; assinar":
        update("sign", {"pt": "sinal"})

    if "covetousnesses" in data and data["covetousnesses"].get("pt") == "avarices":
        update("covetousnesses", {"pt": "avarezas; cobiças"})

    if "fearful" in data and str(data["fearful"].get("pt", "")).startswith("temível; terrível"):
        update("fearful", {"pt": "medroso; temeroso; tímido"})

    if "bare" in data and str(data["bare"].get("pt", "")).startswith("nu; descoberto; levou"):
        update("bare", {"pt": "levou; suportou; deu à luz; nu"})

    if "lieth" in data and data["lieth"].get("pt") == "jaz; deita-se; mente":
        update("lieth", {"pt": "jaz; está deitado; deita-se"})

    if "tables" in data and book_num >= 40 and data["tables"].get("pt") == "tábuas; placas; lousas; mesas":
        update("tables", {"pt": "mesas; tábuas"})

    return changed


def apply_field_map(data: dict, updates: dict, pop_keys_map: dict | None = None) -> int:
    changed = 0
    for key, fields in updates.items():
        if key not in data:
            continue
        entry = data[key]
        dirty = False
        for k, v in fields.items():
            if entry.get(k) != v:
                entry[k] = v
                dirty = True
        if pop_keys_map and key in pop_keys_map:
            for pk in pop_keys_map[key]:
                if pk in entry:
                    del entry[pk]
                    dirty = True
        if dirty:
            changed += 1
    return changed


# ERR-834, ERR-835, ERR-836: Matthew (40)
MATTHEW_UPDATES = {
    # ERR-834: es / id
    "joram": {"es": "Joram"},
    "josias": {"es": "Josías"},
    "urias": {"es": "Urías"},
    "soft": {"es": "blando; suave", "id": "halus; lembut"},
    "signs": {"es": "señales"},
    "thrones": {"es": "tronos"},
    "farm": {"es": "campo; granja", "id": "ladang; tanah"},
    "regardest": {"es": "miras; consideras", "id": "memandang; mempedulikan", "en": "you regard; you look at"},
    "begin": {"es": "comenzar; empezar", "id": "mulai"},
    "reaping": {"es": "segando; cosechando"},
    "constant": {"es": "constante"},
    "released": {"es": "soltó; liberó", "id": "membebaskan; melepaskan"},
    "debts": {"id": "utang; kesalahan"},
    "debt": {"id": "utang"},
    "leaders": {"id": "pemimpin"},
    "state": {"id": "keadaan"},
    "wanting": {"id": "kekurangan; membutuhkan"},
    "councils": {"id": "mahkamah; majelis"},
    "times": {"id": "kali; waktu"},
    "weather": {"id": "cuaca"},
    "authority": {"id": "kuasa; wewenang"},
    "talked": {"id": "berbicara; bercakap"},
    "notable": {"id": "terkenal"},
    "move": {"id": "menggerakkan; bergerak"},
    "miserable": {"id": "malang; sengsara"},
    "attention": {"es": "atención"},
    "depend": {"es": "depender"},
    "saltiness": {"es": "sabor de la sal"},
    "abolish": {"es": "abolir; abrogar"},
    "larger": {"es": "más grande"},
    "divorce": {"es": "divorcio"},
    "accustomed": {"es": "acostumbrado"},
    "honor": {"es": "honrar; honor"},
    "appeal": {"id": "memohon; mengajukan banding"},
    "spoke": {"id": "berbicara"},
    "commotion": {"id": "kegemparan; keributan"},
    "show": {"es": "mostrar"},
    # ERR-835: root
    "leaving": {"root": "leave"},
    "desiring": {"root": "desire"},
    "perceived": {"root": "perceive"},
    "continued": {"root": "continue"},
    "believing": {"root": "believe"},
    "travelling": {"root": "travel"},
    "baptizing": {"root": "baptize"},
    "sicknesses": {"root": "sickness"},
    "alms": {"root": "alms"},
    "scribes": {"root": "scribe"},
    "treasures": {"root": "treasure"},
    "angels": {"root": "angel"},
    "synagogues": {"root": "synagogue"},
    "enemies": {"root": "enemy"},
    "thorns": {"root": "thorn"},
    "sayings": {"root": "saying"},
    "words": {"root": "word"},
    "places": {"root": "place"},
    "possessions": {"root": "possession"},
    "scriptures": {"root": "scripture"},
    "pieces": {"root": "piece"},
    "feasts": {"root": "feast"},
    "parents": {"root": "parent"},
    "sandals": {"root": "sandal"},
    "fishermen": {"root": "fisherman"},
    "mocked": {"root": "mock"},
    "forbad": {"root": "forbid"},
    "fled": {"root": "flee"},
    "awoke": {"root": "awake"},
    "forgiven": {"root": "forgive"},
    "moved": {"root": "move"},
    "sown": {"root": "sow"},
    "doest": {"root": "do"},
    "spoke": {"root": "speak", "id": "berbicara"},
    "expelled": {"root": "expel"},
    "preparation": {"root": "preparation"},
    "abia": {"root": "Abia"},
    "joatham": {"root": "Joatham"},
    "amon": {"root": "Amon"},
    "jews": {"root": "Jew"},
    "canaan": {"root": "Canaan"},
    "sion": {"root": "Sion"},
    "beelzebul": {"root": "Beelzebul"},
    "gethsemane": {"root": "Gethsemane"},
    "golgotha": {"root": "Golgotha"},
    "perez": {"root": "Perez"},
    "judea": {"root": "Judea"},
    "caesar's": {"root": "Caesar"},
    "priest's": {"root": "priest"},
    "man's": {"root": "man"},
    "people's": {"root": "people"},
    "brother's": {"root": "brother"},
    # ERR-836: translit & en
    "brethren": {"translit": "brethren"},
    "departed": {"translit": "departed"},
    "gentiles": {"translit": "gentiles"},
    "easier": {"translit": "easier"},
    "serpents": {"translit": "serpents"},
    "remained": {"translit": "remained"},
    "smoking": {"translit": "smoking"},
    "buyeth": {"translit": "buyeth"},
    "lips": {"translit": "lips"},
    "bade": {"translit": "bade"},
    "gates": {"translit": "gates"},
    "wonders": {"translit": "wonders"},
    "thrown": {"translit": "thrown"},
    "desired": {"translit": "desired"},
    "goats": {"translit": "goats"},
    "watching": {"translit": "watching"},
    "fastest": {"en": "you fast"},
    "loseth": {"en": "loses"},
    "spunge": {"en": "sponge"},
    "killest": {"en": "you kill"},
}

# ERR-839: Mark (41)
MARK_UPDATES = {
    "accompanying": {"es": "acompañando", "id": "menyertai; menemani"},
    "argue": {"es": "discutir; argumentar", "id": "berdebat"},
    "argued": {"es": "discutió; argumentó", "id": "berdebat"},
    "difficult": {"es": "difícil", "id": "sulit; sukar"},
    "guest": {"es": "huésped; invitado"},
    "described": {"es": "describió"},
    "growing": {"es": "creciendo"},
    "permission": {"es": "permiso"},
    "filling": {"id": "mengisi"},
    "beggar": {"es": "mendigo"},
    "attention": {"es": "atención"},
    "saltiness": {"es": "sabor de la sal"},
    "saltness": {"es": "salinidad; sabor de la sal"},
    "larger": {"es": "más grande"},
    "divorce": {"es": "divorcio"},
    "honor": {"es": "honrar; honor"},
    "show": {"es": "mostrar"},
    "spoke": {"id": "berbicara", "root": "speak"},
    "commotion": {"id": "kegemparan; keributan"},
    "deeply": {"id": "dalam-dalam; sangat"},
    "talked": {"id": "berbicara; bercakap"},
    "seeking": {"es": "buscando"},
    "handled": {"es": "manejó; tocó", "id": "menangani; meraba"},
    "perceiving": {"es": "percibiendo", "id": "menyadari; mengetahui"},
    "regardest": {"es": "miras; consideras", "id": "memandang; mempedulikan", "en": "you regard; you look at"},
    "discreetly": {"es": "discretamente; con prudencia"},
    "threw": {"id": "melemparkan", "root": "throw"},
    "signs": {"es": "señales"},
    "released": {"es": "soltó; liberó", "id": "membebaskan; melepaskan"},
    "ah": {"es": "ah; ay", "en": "ah!"},
    # roots
    "scribes": {"root": "scribe"},
    "angels": {"root": "angel"},
    "craved": {"root": "crave"},
    "damned": {"root": "damn"},
    "synagogues": {"root": "synagogue"},
    "moved": {"root": "move"},
    "forgiven": {"root": "forgive"},
    "places": {"root": "place"},
    "plagues": {"root": "plague"},
    "thorns": {"root": "thorn"},
    "grew": {"root": "grow"},
    "sown": {"root": "sow"},
    "kinsmen": {"root": "kinsman"},
    "fled": {"root": "flee"},
    "pieces": {"root": "piece"},
    "works": {"root": "work"},
    "lords": {"root": "lord"},
    "sandals": {"root": "sandal"},
    "clothes": {"root": "clothes"},
    "words": {"root": "word"},
    "possessions": {"root": "possession"},
    "forbad": {"root": "forbid"},
    "restoreth": {"root": "restore"},
    "lackest": {"root": "lack"},
    "doest": {"root": "do"},
    "enemies": {"root": "enemy"},
    "feasts": {"root": "feast"},
    "prayers": {"root": "prayer"},
    "scriptures": {"root": "scripture"},
    "parents": {"root": "parent"},
    "beginnings": {"root": "beginning"},
    "beaten": {"root": "beat"},
    "marred": {"root": "mar"},
    "mocked": {"root": "mock"},
    "preparation": {"root": "preparation"},
    "levi": {"root": "Levi"},
    "bartimaeus": {"root": "Bartimaeus"},
    "jews": {"root": "Jew"},
    # translit
    "serpents": {"translit": "serpents"},
    "respected": {"translit": "respected"},
    "departed": {"translit": "departed"},
    "easier": {"translit": "easier"},
    "brethren": {"translit": "brethren"},
    "increased": {"translit": "increased"},
    "lips": {"translit": "lips"},
    "gentiles": {"translit": "gentiles"},
    "wonders": {"translit": "wonders"},
    "thrown": {"translit": "thrown"},
    "desired": {"translit": "desired"},
}

# ERR-840 & ERR-841: Luke (42)
LUKE_UPDATES = {
    # ERR-840: PT glosses
    "lying": {"pt": "deitado; jazendo; mentindo"},
    "hail": {"pt": "salve; ave; saudar"},
    "box": {"pt": "caixa; vaso"},
    "lighted": {"pt": "acendeu; desceu"},
    "charged": {"pt": "ordenou; mandou; acusou"},
    "charge": {"pt": "encargo; ordem; acusação"},
    "handle": {"pt": "apalpar; tocar; manejar", "id": "meraba; memegang"},
    "staves": {"pt": "bordões; varas"},
    "bank": {"pt": "banco; margem"},
    "wasted": {"pt": "desperdiçou; dissipou"},
    "reckoned": {"pt": "contado; considerado"},
    "commended": {"pt": "elogiou; louvou; encomendou"},
    "burning": {"pt": "acesas; ardendo; queimadura"},
    "wiped": {"pt": "enxugou; limpou"},
    "draught": {"pt": "pesca; lanço"},
    "gluttonous": {"pt": "comilão; glutão"},
    "abased": {"pt": "humilhado; rebaixado"},
    "hurt": {"pt": "fazer mal; ferir; dano"},
    "Lot": {"pt": "Ló"},
    "On": {"pt": "sobre; em", "pos": "ADP"},
    "Put": {"pt": "pôr; colocar", "pos": "VERB"},
    "Hen": {"pt": "galinha"},
    "setting": {"pt": "pôr do sol; pondo"},
    "settle": {"pt": "decidir; firmar; resolver"},
    # ERR-841: es / id / root / translit / en / pos
    "cliff": {"es": "acantilado; precipicio"},
    "unworthy": {"es": "indigno", "id": "tidak layak"},
    "guilt": {"es": "culpa"},
    "difficult": {"es": "difícil", "id": "sulit; sukar"},
    "saltiness": {"es": "sabor de la sal"},
    "show": {"es": "mostrar"},
    "honor": {"es": "honrar; honor"},
    "soft": {"es": "blando; suave", "id": "halus; lembut"},
    "dear": {"id": "dikasihi; tercinta"},
    "state": {"id": "keadaan"},
    "urge": {"es": "instar; apremiar", "id": "mendesak"},
    "citizen": {"id": "warga negara; penduduk"},
    "scribes": {"id": "ahli Taurat", "root": "scribe"},
    "threw": {"id": "melemparkan", "root": "throw"},
    "released": {"es": "soltó; liberó", "id": "membebaskan; melepaskan"},
    "seasoned": {"id": "dibumbui; diberi rasa"},
    "testimony": {"id": "kesaksian"},
    "talked": {"id": "berbicara; bercakap"},
    "guest": {"es": "huésped; invitado"},
    "indebted": {"es": "endeudado"},
    "ninevites": {"id": "orang Niniwe"},
    "sayings": {"root": "saying"},
    "enemies": {"root": "enemy"},
    "angels": {"root": "angel"},
    "prayers": {"root": "prayer"},
    "jews": {"root": "Jew"},
    "kinsmen": {"root": "kinsman"},
    "ordinances": {"root": "ordinance"},
    "words": {"root": "word"},
    "grew": {"root": "grow"},
    "shone": {"root": "shine"},
    "fled": {"root": "flee"},
    "forbad": {"root": "forbid"},
    "forgiven": {"root": "forgive"},
    "mocked": {"root": "mock"},
    "swore": {"root": "swear"},
    "mightier": {"root": "mighty"},
    "creditor": {"root": "creditor"},
    "clothes": {"root": "clothes"},
    "levi": {"root": "Levi"},
    "jairus": {"root": "Jairus"},
    "zacchaeus": {"root": "Zacchaeus"},
    "cleopas": {"root": "Cleopas"},
    "abia": {"root": "Abia"},
    "judea": {"root": "Judea"},
    "priest's": {"root": "priest"},
    "man's": {"root": "man"},
    "Abraham's": {"root": "Abraham"},
    "brethren": {"translit": "brethren"},
    "departed": {"translit": "departed"},
    "easier": {"translit": "easier"},
    "desired": {"translit": "desired"},
    "bade": {"translit": "bade"},
    "highest": {"en": "highest; Most High"},
    "tribute": {"en": "tribute; tax"},
    "pharisee": {"pos": "NOUN"},
    "pharisees": {"pos": "NOUN"},
    "Sadducees": {"pos": "NOUN"},
    "sadducees": {"pos": "NOUN"},
    "gentiles": {"pos": "NOUN"},
    "levite": {"pos": "NOUN"},
}

LUKE_POP_KEYS = {
    "On": ("proper",),
    "Put": ("proper",),
    "Hen": ("proper",),
    "pharisee": ("proper",),
    "pharisees": ("proper",),
    "Sadducees": ("proper",),
    "sadducees": ("proper",),
    "gentiles": ("proper",),
    "levite": ("proper",),
}

COMMON_WORDS_LOWER_TRANSLIT = {
    "she", "not", "verily", "whence", "pay", "hang", "whereupon",
    "wheresoever", "casting", "even", "set", "art", "so", "nothing",
    "ought", "hinder", "he",
}


def fix_translit_case(data: dict) -> int:
    changed = 0
    for key, entry in data.items():
        if key.lower() in COMMON_WORDS_LOWER_TRANSLIT and not entry.get("proper"):
            tl = entry.get("translit")
            if isinstance(tl, str) and tl != tl.lower():
                entry["translit"] = tl.lower()
                changed += 1
    return changed


def main():
    total_files_changed = 0
    total_entries_changed = 0

    for path in sorted(glob.glob(os.path.join(BASE_DIR, "*.json"))):
        name = os.path.basename(path)
        stem = name[:-5]
        if not stem.isdigit():
            continue
        book_num = int(stem)
        with open(path, encoding="utf-8") as f:
            data = json.load(f)

        changes = 0
        changes += fix_common(book_num, data)
        if book_num == 40:
            changes += apply_field_map(data, MATTHEW_UPDATES)
            changes += fix_translit_case(data)
        elif book_num == 41:
            changes += apply_field_map(data, MARK_UPDATES)
            changes += fix_translit_case(data)
        elif book_num == 42:
            changes += apply_field_map(data, LUKE_UPDATES, LUKE_POP_KEYS)
            changes += fix_translit_case(data)

        if changes > 0:
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
            total_files_changed += 1
            total_entries_changed += changes

    print(f"Done: updated {total_entries_changed} entries across {total_files_changed} files.")


if __name__ == "__main__":
    main()
