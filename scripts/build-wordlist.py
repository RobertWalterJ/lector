# SPDX-License-Identifier: GPL-3.0-or-later
# Rebuilds src/documents/wordlist.js. Needs: pip install wordfreq, and words_alpha.txt from
# https://github.com/dwyl/english-words (The Unlicense) saved next to this script's working directory.
# Usage: python scripts/build-wordlist.py words_alpha.txt
import re, sys
from wordfreq import top_n_list

dw = {w.strip().lower() for w in open(sys.argv[1]) if w.strip()}
out = []
for w in top_n_list('en', 120000):
    if re.fullmatch(r'[a-z]{4,14}', w) and w in dw:
        out.append(w)
    if len(out) >= 32000:
        break
hdr = open('src/documents/wordlist.js').read().split('export const WORDS = `')[0]
open('src/documents/wordlist.js', 'w').write(hdr + 'export const WORDS = `' + ' '.join(sorted(set(out))) + '`;\n')
