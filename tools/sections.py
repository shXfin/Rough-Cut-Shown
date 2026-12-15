# sections.py: one label text colour per section, the same in every scrub, so the editor never mixes up the hooks.
# of(section name from lines.json) -> (section, marker colour number, text colour)
#   Hook 1 orange, Hook 2 pink (marker red), Hook 3 violet, Hook 4 green, everything else (the body) blue.
#   Works with "HOOK", "HOOK 2", "HOOKB", "Hook 3 intro". A fifth hook starts over at orange.
# build_scrub.py colours the text labels with it, ppro_markers.py the line markers.
import re
HOOKS = [(3, "#FF8C1A"), (1, "#FF6FB5"), (2, "#B59CFF"), (0, "#6FD98A")]
BODY = ("BODY", 6, "#4DB8FF")
def of(beat):
    m = re.match(r"HOOK[\s_-]*(\d+|[A-H](?![A-Z]))?", str(beat or "").strip().upper())
    if not m: return BODY
    x = m.group(1) or "1"; n = int(x) if x.isdigit() else ord(x) - 64
    return (f"HOOK {n}",) + HOOKS[(n - 1) % len(HOOKS)]
