# Pronunciation pack sources and decisions

Packs change the audio only; the on-screen text never changes. Research was done by web search (a standard-depth pass) plus the author's knowledge of Ontario practice. Where a source could not be fetched in full, the entry is marked "from practice" and is limited to spelling out letters, which cannot be wrong.

## Sources consulted

- Ontario e-Laws, statute pages, for the citation forms `R.S.O. 1990, c. P.13`, `c. C.27`, `c. E.18` (Conservation Authorities Act and Environmental Assessment Act pages confirmed): https://www.ontario.ca/laws/statute/90c27/v30 and https://www.ontario.ca/laws/statute/90e18/v12
- Ontario Regulations Act (regulation citation, "Ontario Reg."): https://www.ontario.ca/laws/statute/90r21/v4
- Queen's University COAL legal citation guide, how to cite regulations (R.R.O. 1990, Reg. NNN; O. Reg. NNN/YY): https://guides.library.queensu.ca/legalcitation-COAL/how-to-cite-regulations
- Mohawk College legal citation guide, legislation: https://library.mohawkcollege.ca/topic-guides/legal-citations/legislation
- Seneca Polytechnic Ontario law research guide: https://library.senecapolytechnic.ca/law/ontario
- Ontario Land Tribunal e-decisions (case number shapes `OLT-22-003991`, older `PL130028`): https://www.omb.gov.on.ca/e-decisions/OLT-22-003991-APR-09-2024-ORD.docx and https://olt.gov.on.ca/wp-content/uploads/Disposition-Chart-Q3-SEP-05-2025.pdf
- Provincial Planning Statement 2024 commentary (strategic growth areas, MTSA, PMTSA carried over from the Growth Plan): https://www.osler.com/en/insights/updates/ontario-government-releases-long-anticipated-provincial-planning-statement/ and https://weirfoulds.com/out-with-the-old-in-with-the-new-provincial-policy-statement-2024
- Toronto zoning for MTSAs (MTSA / PMTSA terms in use): https://www.toronto.ca/city-government/planning-development/planning-studies-initiatives/zoning-for-major-transit-station-areas/
- Ontario Heritage Act Part IV (individual properties) and Part V (heritage conservation districts), municipal explainers: https://www.aurora.ca/business-and-development/planning-and-development/heritage-planning/part-iv-and-part-v-heritage-designation/ and https://uwaterloo.ca/heritage-resources-centre/blog/tale-two-parts-part-ivs-part-vs
- York Region transit glossary (BRT, RER, GO terms): https://yrt.ca/en/about-us/glossary-of-terms.aspx
- MTO Guidelines for the Preparation of Traffic Impact Studies (2014), cited in municipal TIS documents, e.g. https://www.mississauga.ca/wp-content/uploads/2024/03/13112214/Traffic-Impact-Study-%E2%80%93-February-2024.pdf
- Not independently confirmed online (author's knowledge): the full list of Ontario Regulation citation forms, OLT/PL numbering rules, the expansion of each housing and environment acronym. Spell-out only.

## Pack: planning (ontario-planning-legal.json)

Design: citation shapes are regex patterns; everything else is a literal.

- Statutes: `R.S.O. 1990, c. P.13` reads "Revised Statutes of Ontario, 1990, chapter P 13". `S.O. 2022, c. 21, Sched. 9` reads "Statutes of Ontario, 2022, chapter 21, Schedule 9". Federal `R.S.C. 1985, c. F-14` and `S.C. 2012, c. 19`. `R.R.O. 1990, Reg. 829`. The bare `year, c. N` form is handled only after a four-digit year and a comma, so "c." elsewhere is untouched.
- Sections: `s. 34(1)(a)` reads "section 34, subsection 1, clause a". In Ontario drafting a lettered paragraph under a subsection is a "clause"; a numbered one is a "paragraph". `section 34(1)` written out is handled the same way. Bare `s. 34`, `ss. 35 to 36`, `sec.`, `subs.`, `para.`, `paras.`, `cl.` work only when a number or "(" follows.
- Policy numbers: `1.1.3.2` reads "1 point 1 point 3 point 2" (three or four parts of one or two digits, so phone numbers, IP addresses and dates are left alone).
- By-laws: `By-law 569-2013` reads "By-law 569 dash 2013" (so "-" is not read as "minus"). Only after the word By-law/Bylaw.
- OLT numbers: `PL210123` reads "P L 21 01 23" and `OLT-22-003991` reads "O L T 22, 00 39 91"; "Case No." becomes "Case number" only when a letter code follows.
- `v.` becomes "versus" only before a capital letter; `et al.` becomes "and others"; `et seq.` "and following".
- Report series (S.C.R., D.L.R., O.R. (3d), M.P.L.R., O.M.B.R., O.A.C., C.E.L.R.) are written out; neutral citations ONCA, ONSC, SCC are spelled.
- `O. Reg. 543/06` stays "Ontario Regulation 543/06" (digits unchanged) because dictionary.test.js pins that output. "543 oh six" was considered and not used.
- Areas: `m²`/`m2`, `km²`, `ha`, `sq. ft.`, `sq. m.`.
- Acronyms: all case-sensitive. Plural forms are separate entries because a literal never matches inside a longer word (OPAs, ZBAs, and so on). Possessives (OLT's) work automatically.

Left out deliberately:

- `CPS`: ambiguous (no single Ontario planning meaning). `CPPS` (Community Planning Permit System) is included.
- `R. v.` / `Re`: the spoken form of "R." varies (the Crown, the King, Regina). `Re` is read acceptably by engines.
- `ex rel.`: practitioners say "ex rel"; no safe expansion.
- `CanLII` and "(ON OLT)" tails: pronunciation of CanLII is unconfirmed.
- `ROW`: moved to the transport pack ("right of way"), since it collides with the ordinary word and with "rest of world".
- `TMSA` is kept as spelled letters from the original pack, but it is not a standard term I could confirm (MTSA is the standard term); spelling it is harmless.
- `ANSI`: planners say it both as letters and as a word; letters chosen.
- Z in `ZBA`/`ZBL` is spelled "Z" (the voice decides "zed" or "zee"). Changing to "zed" would be right for Canadian listeners on every voice; offered to the lead as a decision.

## Pack: general (general.json)

Added only unambiguous abbreviations: Sched., Figs., vs., incl., Corp., Dept., Govt., Ave., Blvd., Rd., Hwy., Pkwy., Cres. Left out: St. (Saint or Street), Dr. (Doctor or Drive), Co., Assoc. (Association or Associates), N.B. (note well or New Brunswick).

## Pack: housing-finance

Sources: author's knowledge of CMHC and Ontario housing programmes (spell-outs only). Money shorthand (`$5M`, `$1.2B`, `$500k`) and density/price units (`psf`, `uph`, `upha`) are handled because engines mangle them.

Left out: `NOAH` (engines already say "Noah", and that is how practitioners say it), `COCHI` (spoken as a word; unconfirmed), `LIHTC` (United States), `CIL` (cash in lieu; spoken as words, and clashes with a UK term), `POPS` and `TIF` (said as words), `DC`, `CBC`, `IZ` (these live in the planning pack).

## Pack: environment-heritage

Sources: Ontario Heritage Act explainers (Part IV, Part V, Part VI roman numerals read as numbers), e-Laws for the Conservation Authorities Act and Environmental Assessment Act, author's knowledge for the source water, natural heritage and EA acronyms.

Left out: `SARA` and `NOAH`-style acronyms said as words, `COSEWIC` (spelling of spoken form uncertain), `HIS` (collides with the word "his" in all-capital headings), `CHER` and `CHIA` (spoken as words), `NHIC`. `SAR` is spelled as letters rather than expanded.

## Pack: transport-transit

Sources: York Region transit glossary, Metrolinx descriptions of RER, MTO TIS guidelines, municipal TIS documents. Complete streets, level of service wording and GO Transit need no entries, because engines read the words fine.

Left out: `AT`, `ITS`, `TAC` (ordinary words or unclear), `GO` and `VIA` (words).

## Pack: academic-citations (optional fourth pack)

Recommended because planners read journal articles and reports constantly: et al., ibid., op. cit., cf., viz., vol./vols., ch./chs., "3rd ed.", "(ed.)", n.d., Ph.D., DOI, ISBN, ISSN, circa. DOI links are collapsed to "D O I link" because a spoken DOI string is unlistenable; this removes text from the audio, so it is worth a line in the Settings description. `ed.` alone is not expanded (edition or editor).

## Technical note for the lead

`"next": "capital"` is not case-sensitive in practice. dictionary.js compiles with the `i` flag and `\p{Lu}` matches lower-case letters under `iu`, so "v. jones" would also match. The `v.` rule therefore uses a regex lookahead with `caseSensitive: true`. No literal in the packs now uses `"next": "capital"`.
