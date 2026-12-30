import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { compileRules, applyPronunciations } from '../src/pronunciation/dictionary.js';

const PACK_FILES = {
  planning: 'ontario-planning-legal.json',
  general: 'general.json',
  'housing-finance': 'housing-finance.json',
  'environment-heritage': 'environment-heritage.json',
  'transport-transit': 'transport-transit.json',
  'academic-citations': 'academic-citations.json',
};

const load = (file) => JSON.parse(fs.readFileSync(new URL(`../src/pronunciation/packs/${file}`, import.meta.url), 'utf8'));
const packs = Object.fromEntries(Object.entries(PACK_FILES).map(([id, file]) => [id, load(file)]));
const speak = (id, text) => applyPronunciations(text, compileRules([packs[id].entries])).text;

// ---------------------------------------------------------------------------------------
// Fixtures: [written text, spoken text]. Every pattern rule must be triggered by at least one.
// ---------------------------------------------------------------------------------------
const FIXTURES = {
  planning: [
    // Statute citations
    ['The Planning Act, R.S.O. 1990, c. P.13, applies.', 'The Planning Act, Revised Statutes of Ontario, 1990, chapter P 13, applies.'],
    ['R.S.O. 1990, c. 12', 'Revised Statutes of Ontario, 1990, chapter 12'],
    ['Bill 23 became S.O. 2022, c. 21, Sched. 9.', 'Bill 23 became Statutes of Ontario, 2022, chapter 21, Schedule 9.'],
    ['S.O. 2006, c. 11', 'Statutes of Ontario, 2006, chapter 11'],
    ['R.S.C. 1985, c. F-14', 'Revised Statutes of Canada, 1985, chapter F 14'],
    ['R.S.C. 1985, c. 11 (3rd Supp.)', 'Revised Statutes of Canada, 1985, chapter 11 (3rd Supp.)'],
    ['S.C. 2012, c. 19', 'Statutes of Canada, 2012, chapter 19'],
    ['R.R.O. 1990, Reg. 829', 'Revised Regulations of Ontario, 1990, Regulation 829'],
    ['the Act, 1990, c. P.13', 'the Act, 1990, chapter P 13'],
    ['the Act, 2001, c. 25', 'the Act, 2001, chapter 25'],
    ['O. Reg. 543/06 applies.', 'Ontario Regulation 543/06 applies.'],
    ['Ont. Reg. 5', 'Ontario Regulation 5'],
    // Section references
    ['See s. 34(1)(a) of the Act.', 'See section 34, subsection 1, clause a of the Act.'],
    ['s. 51(24) applies', 'section 51, subsection 24 applies'],
    ['Under s. 37(1), the City', 'Under section 37, subsection 1, the City'],
    ['See s. 16.1(2)', 'See section 16.1, subsection 2'],
    ['section 34(1) applies', 'section 34, subsection 1 applies'],
    ['Section 34(1)(b) applies', 'section 34, subsection 1, clause b applies'],
    ['See s. 34 and ss. 35 to 36.', 'See section 34 and sections 35 to 36.'],
    ['See sec. 5', 'See section 5'],
    ['Refer to subs. 5(1).', 'Refer to subsection 5(1).'],
    ['See para. 3 and paras. 4 to 6', 'See paragraph 3 and paragraphs 4 to 6'],
    ['cl. (a) applies', 'clause (a) applies'],
    // Policy numbers
    ['Policy 1.1.3.2 applies.', 'Policy 1 point 1 point 3 point 2 applies.'],
    ['Policy 2.1.6 applies.', 'Policy 2 point 1 point 6 applies.'],
    // By-laws and bills
    ['Zoning By-law 569-2013', 'Zoning By-law 569 dash 2013'],
    ['By-law 438-86', 'By-law 438 dash 86'],
    ['Bylaw 20-2023 applies', 'Bylaw 20 dash 2023 applies'],
    ['Bill C-5', 'Bill C 5'],
    ['Bill S-12', 'Bill S 12'],
    // Tribunal case numbers
    ['OLT Case No. PL210123 was heard.', 'O L T Case number P L 21 01 23 was heard.'],
    ['OLT-22-003991', 'O L T 22, 00 39 91'],
    // Case styles and reports
    ['Smith v. Jones', 'Smith versus Jones'],
    ['Smith et al. v. Jones', 'Smith and others versus Jones'],
    ['See s. 5 et seq. for details', 'See section 5 and following for details'],
    ['[2005] 3 S.C.R. 388', '[2005] 3 Supreme Court Reports 388'],
    ['(1998), 40 O.R. (3d) 5', '(1998), 40 Ontario Reports, third series 5'],
    ['(1990), 12 O.R. (2d) 5', '(1990), 12 Ontario Reports, second series 5'],
    ['O.R. 55', 'Ontario Reports 55'],
    ['12 D.L.R. 5', '12 Dominion Law Reports 5'],
    ['5 M.P.L.R. 9', '5 Municipal and Planning Law Reports 9'],
    ['5 O.M.B.R. 9', '5 Ontario Municipal Board Reports 9'],
    ['5 O.A.C. 9', '5 Ontario Appeal Cases 9'],
    ['5 C.E.L.R. 9', '5 Canadian Environmental Law Reports 9'],
    ['2019 ONCA 123', '2019 O N C A 123'],
    ['2020 ONSC 45', '2020 O N S C 45'],
    ['2019 SCC 4', '2019 S C C 4'],
    ['Toronto, Ont.', 'Toronto, Ontario'],
    // Measures
    ['2,500 m² of GFA', '2,500 square metres of G F A'],
    ['100 m2', '100 square metres'],
    ['3.5 km²', '3.5 square kilometres'],
    ['2.5 ha site', '2.5 hectares site'],
    ['a 1 ha site', 'a 1 hectare site'],
    ['11 ha', '11 hectares'],
    ['1,200 sq. ft. unit', '1,200 square feet unit'],
    ['800 sq.ft. and 50 sq. m. and 20 sq.m.', '800 square feet and 50 square metres and 20 square metres'],
    ['1,200 sq. ft and 50 sq. m', '1,200 square feet and 50 square metres'],
    // Acronyms
    // ZBA gets a short pause after it (a comma) because the voice otherwise clips the final A;
    // chosen by ear, sample 4. No second comma when punctuation already follows.
    ['The OPA, ZBA and SPA were appealed to the OLT.', 'The O P A, zed B A, and S P A were appealed to the O L T.'],
    ['The ZBA, issued today, stands.', 'The zed B A, issued today, stands.'],
    ['It was a ZBA.', 'It was a zed B A.'],
    ['Two ZBAs were filed.', "Two zed B A's, were filed."],
    ['The ZBAs, both of them.', "The zed B A's, both of them."],
    ["The OPA's and the OPAs", "The O P A's and the O P A's"],
    ['The OP and the ROP and ROPA', 'The O P and the R O P and R O P A'],
    ['Many OPs, ZBAs, SPAs', "Many O P's, zed B A's, S P A's"],
    ['MZOs, CIPs and SASPs', "M Z O's, C I P's and S A S P's"],
    ['The MZO, CIP, SASP and CPPS', 'The M Z O, C I P, S A S P and C P P S'],
    ['The LPAT, the OMB and TLAB', 'The L P A T, the O M B and T lab'],
    ['PPS 2024, OPPI, RPP, MCIP, PJR', 'P P S 2024, O P P I, R P P, M C I P, P J R'],
    ['GFA and FSI', 'G F A and F S I'],
    ['MTSAs and PMTSAs in the GGH, GTHA and GGHA', "M T S A's and P M T S A's in the G G H, G T H A and G G H A"],
    ['An MTSA, a PMTSA, a TMSA and a UGC', 'An M T S A, a P M T S A, a T M S A and a U G C'],
    ['The CofA, MMAH, MMA, OBC and ARA', 'The C of A, M M A H, M M A, O B C and A R A'],
    ['The NHS, ORM, ESAs, PSWs, ANSI', "The N H S, O R M, E S A's, P S W's, A N S I"],
    ['The CA reviewed the EA and HIA.', 'The C A reviewed the E A and H I A.'],
    ["The CAs, EAs, HIAs and HCDs", "The C A's, E A's, H I A's and H C D's"],
    ['The OHA, TRCA, DC and CBC', 'The O H A, T R C A, D C and C B C'],
    ["DCs and CBCs, IZ", "D C's and C B C's, I Z"],
    ['ERO, AMO, CMA, BIAs, RFP, RFPs, RFQ', "E R O, A M O, C M A, B I A's, R F P, R F P's, R F Q"],
    ['MTO, TTC, LRT and BRT', 'M T O, T T C, L R T and B R T'],
    ['TOcore, the RAC zone, TGS and ZBL', 'T O core, the R A C zone, T G S and zed B L'],
  ],
  general: [
    ['Use e.g. maps, i.e. plans, etc. now', 'Use for example maps, that is plans, et cetera now'],
    ['See Fig. 3 and Figs. 4 and 5', 'See Figure 3 and Figures 4 and 5'],
    ['approx. 5, incl. tax, A vs. B', 'approximately 5, including tax, A versus B'],
    ['Sched. 9, No. 5, Nos. 6 and 7, p. 2, pp. 3 to 4', 'Schedule 9, number 5, numbers 6 and 7, page 2, pages 3 to 4'],
    ['Acme Inc., Beta Ltd., Gamma Corp., the Dept. of Works and Govt. of Ontario', 'Acme Incorporated, Beta Limited, Gamma Corporation, the Department of Works and Government of Ontario'],
    ['Yonge Ave., Bloor Rd., Lakeshore Blvd., Hwy. 401, Don Valley Pkwy. and Shaw Cres.', 'Yonge Avenue, Bloor Road, Lakeshore Boulevard, Highway 401, Don Valley Parkway and Shaw Crescent'],
  ],
  'housing-finance': [
    ['The loan is $5M.', 'The loan is 5 million dollars.'],
    ['A $1.2B program', 'A 1.2 billion dollars program'],
    ['A $500k grant', 'A 500 thousand dollars grant'],
    ['A $75K fee', 'A 75 thousand dollars fee'],
    ['Rents of $450 psf', 'Rents of $450 per square foot'],
    ['At 120 uph and 85 upha', 'At 120 units per hectare and 85 units per hectare'],
    ['CMHC and MLI Select via ACLP, RCFi, HAF and NHCF', 'C M H C and M L I Select via A C L P, R C F I, H A F and N H C F'],
    ['OPHI, CHPI, RGI, ODSP, TCHC, CMSM and DSSAB', 'O P H I, C H P I, R G I, O D S P, T C H C, C M S M and D S S A B'],
    ['Under the RTA, the LTB hears disputes.', 'Under the R T A, the L T B hears disputes.'],
    ['ARUs and ADUs, an ARU, an ADU', "A R U's and A D U's, an A R U, an A D U"],
    ['DCA, HST, GST, CRA', 'D C A, H S T, G S T, C R A'],
    ['AMI and AMR', 'A M I and A M R'],
    ['NOI, NPV, IRR, ROI, LTV, DSCR', 'N O I, N P V, I R R, R O I, L T V, D S C R'],
  ],
  'environment-heritage': [
    ['A Phase I ESA, then a Phase II ESA and a Phase III ESA.', 'A Phase one E S A, then a Phase two E S A and a Phase three E S A.'],
    ['Part IV designations and Part V districts; Part VI covers archaeology.', 'Part 4 designations and Part 5 districts; Part 6 covers archaeology.'],
    ['The OHA, OHT, HCD and HIA', 'The O H A, O H T, H C D and H I A'],
    ['HCDs and HIAs', "H C D's and H I A's"],
    ['CHL and CHVI with MCM and MHSTCI', 'C H L and C H V I with M C M and M H S T C I'],
    ['TRCA, CVC, LSRCA, GRCA, NPCA and HCA', 'T R C A, C V C, L S R C A, G R C A, N P C A and H C A'],
    ['The CAA, MNRF and MECP', 'The C A A, M N R F and M E C P'],
    ['A PSW, ESA, ANSI, KNHF, KHF, SWH, ELC, SAR', 'A P S W, E S A, A N S I, K N H F, K H F, S W H, E L C, S A R'],
    ['DBH and TPZ', 'D B H and T P Z'],
    ['EIS, EIA, ESR, EPR', 'E I S, E I A, E S R, E P R'],
    ['ORM, ORMCP, NEP, NEC, NEPDA, GBP, GBA', 'O R M, O R M C P, N E P, N E C, N E P D A, G B P, G B A'],
    ['EA, EAA, MCEA, EBR, IAAC, DFO', 'E A, E A A, M C E A, E B R, I A A C, D F O'],
    ['CWA, SWP, WHPA, IPZ, HVA, SGRA, ICA', 'C W A, S W P, W H P A, I P Z, H V A, S G R A, I C A'],
    ['PTTW, ECA, EASR, EPA, OWRA', 'P T T W, E C A, E A S R, E P A, O W R A'],
    ['LID, SWM and ESC', 'L I D, S W M and E S C'],
  ],
  'transport-transit': [
    ['Speed limit 50 km/h.', 'Speed limit 50 kilometres per hour.'],
    ['60 kph', '60 kilometres per hour'],
    ['1,200 vph and 800 veh/h', '1,200 vehicles per hour and 800 vehicles per hour'],
    ['12,000 vpd', '12,000 vehicles per day'],
    ['AM/PM peak hours', 'A M and P M peak hours'],
    ['the AM peak and the PM peak', 'the A M peak and the P M peak'],
    ['within the R.O.W. limits', 'within the right of way limits'],
    ['The ROW and two ROWs', 'The right of way and two rights of way'],
    ['TTC, MTO, LRT, LRV, BRT, SRT, RER, UPX and DRT', 'T T C, M T O, L R T, L R V, B R T, S R T, R E R, U P X and D R T'],
    ["MTSAs and PMTSAs, an MTSA, a PMTSA", "M T S A's and P M T S A's, an M T S A, a P M T S A"],
    ['TOD, TMP, TDM, LOS, AADT, ADT', 'T O D, T M P, T D M, L O S, A A D T, A D T'],
    ['TIS, TIA, TTS, HOV, VKT, VMT, OTM', 'T I S, T I A, T T S, H O V, V K T, V M T, O T M'],
    ['QEW, DVP, CN and CPKC', 'Q E W, D V P, C N and C P K C'],
  ],
  'academic-citations': [
    ['Smith et al. (2020)', 'Smith and others (2020)'],
    ['Planning Theory, 3rd ed. Oxford', 'Planning Theory, 3rd edition Oxford'],
    ['the 2nd ed.', 'the 2nd edition'],
    ['See https://doi.org/10.1000/xyz123.', 'See D O I link.'],
    ['https://dx.doi.org/10.1/abc and (https://doi.org/10.1/a)', 'D O I link and (D O I link)'],
    ['c. 1850 and c. 2005', 'circa 1850 and circa 2005'],
    ['ca. 1900', 'circa 1900'],
    ['Smith, ibid., p. 5', 'Smith, in the same place, p. 5'],
    ['Jones, op. cit., 5 and Lee, loc. cit., 6', 'Jones, in the work cited, 5 and Lee, in the place cited, 6'],
    ['cf. Smith, viz. the Act, esp. s. 5', 'compare Smith, namely the Act, especially s. 5'],
    ['vol. 12 and vols. 1 to 3', 'volume 12 and volumes 1 to 3'],
    ['ch. 2 and chs. 3 to 4', 'chapter 2 and chapters 3 to 4'],
    ['Jones (ed.) and Smith (eds.)', 'Jones editor and Smith editors'],
    ['Smith (n.d.)', 'Smith (no date)'],
    ['A Ph.D. student and a PhD', 'A P H D student and a P H D'],
    ['DOI, ISBN and ISSN', 'D O I, I S B N and I S S N'],
  ],
};

// Text that must come through untouched (false-positive guards).
const UNCHANGED = {
  planning: [
    'She booked a spa day.',
    'An op-ed piece, and the ca of it.',
    'The word section is not changed.',
    'Section 34 and section 37 are discussed.',
    'The letter s. was missing.',
    'Bill 23 passed.',
    'Call 416.555.1234.',
    'The address is 192.168.1.1.',
    'Version 2.0 shipped on 2024.10.17.',
    'See c. 1850.',
    'Ha ha ha.',
    'About 3 hammers and 5 m of fill.',
    'Case No. 5 was heard.',
    'See v. 3 and Smith v. jones.',
    'Opal and TOPAZ',
    'A dc motor, an olt, the ea and the dc.',
    'No. I disagree.',
  ],
  general: [
    'No. I disagree.',
    'The letter p. was missing.',
    'Ave Maria and the Rd runs on.',
    'He said no.',
  ],
  'housing-finance': [
    'The loan is $5 Million.',
    'Ami went home, and the irr and gst stayed.',
    'He paid $5 in cash.',
    'She is an uphill walker.',
  ],
  'environment-heritage': [
    'part iv of the act',
    'Part Vienna and Part 4',
    'Close the lid.',
    'The sar and the nec.',
    'A Phase 1 report.',
  ],
  'transport-transit': [
    'A row of houses at Row 5.',
    'I woke up at 9 am peak.',
    'CNN reported on los Angeles; Tis the season.',
    'He drove 50 miles per hour.',
  ],
  'academic-citations': [
    'The ed. note, and see c. 5.',
    'ch. Smith wrote about vol. of water.',
    'She said ca is a province code; ca. the end.',
    'The doi is missing.',
  ],
};

describe('pack files', () => {
  for (const [id, pack] of Object.entries(packs)) {
    describe(id, () => {
      it('parses and carries its id', () => {
        expect(pack.id).toBe(id);
        expect(Array.isArray(pack.entries)).toBe(true);
        expect(pack.entries.length).toBeGreaterThan(0);
      });

      it('has a spoken form on every entry, and exactly one of from / pattern', () => {
        for (const e of pack.entries) {
          expect(typeof e.to, JSON.stringify(e)).toBe('string');
          expect(e.to.length, JSON.stringify(e)).toBeGreaterThan(0);
          const hasFrom = typeof e.from === 'string' && e.from.length > 0;
          const hasPattern = typeof e.pattern === 'string' && e.pattern.length > 0;
          expect(hasFrom !== hasPattern, JSON.stringify(e)).toBe(true);
          if (e.next !== undefined) expect(['digit', 'capital']).toContain(e.next);
        }
      });

      it('has no duplicate rules', () => {
        const keys = pack.entries.map((e) => (e.pattern ? `p|${e.pattern}` : `${e.caseSensitive ? e.from : e.from.toLowerCase()}|${e.next ?? ''}|${e.caseSensitive ? 1 : 0}`));
        expect(new Set(keys).size).toBe(keys.length);
      });

      it('compiles every rule (none silently skipped)', () => {
        expect(compileRules([pack.entries]).lookup.size).toBe(pack.entries.length);
      });

      it('uses only named capture groups in patterns, all referenced by "to" exist', () => {
        for (const e of pack.entries.filter((x) => x.pattern)) {
          expect(/(?<!\\)\((?!\?)/.test(e.pattern), `numbered group in ${e.pattern}`).toBe(false);
          const names = [...e.pattern.matchAll(/\(\?<([A-Za-z]\w*)>/g)].map((m) => m[1]);
          for (const [, ref] of e.to.matchAll(/\{(\w+)\}/g)) expect(names, `${e.pattern} -> ${e.to}`).toContain(ref);
        }
      });

      it('every pattern rule is exercised by a fixture', () => {
        for (const e of pack.entries.filter((x) => x.pattern)) {
          const alone = compileRules([[e]]);
          const hit = FIXTURES[id].some(([input]) => applyPronunciations(input, alone).text !== input);
          expect(hit, `no fixture for pattern ${e.pattern}`).toBe(true);
        }
      });

      it('every literal rule works on its own written form (and is not shadowed)', () => {
        const compiled = compileRules([pack.entries]);
        for (const e of pack.entries.filter((x) => x.from)) {
          const tail = e.next === 'digit' ? ' 5' : e.next === 'capital' ? ' Smith' : '';
          const out = applyPronunciations(`${e.from}${tail}`, compiled).text;
          expect(out, `literal ${e.from}`).toBe(`${e.to}${tail}`);
        }
      });

      it('gives the expected spoken text for each fixture', () => {
        for (const [input, expected] of FIXTURES[id]) expect(speak(id, input), input).toBe(expected);
      });

      it('leaves ordinary text alone', () => {
        for (const text of UNCHANGED[id]) expect(speak(id, text), text).toBe(text);
      });
    });
  }
});

describe('packs together (as the extension runs them)', () => {
  const both = compileRules([packs.general.entries, packs.planning.entries]);
  const run = (t) => applyPronunciations(t, both).text;

  it('keeps the long-standing behaviours', () => {
    expect(run('See s. 34 and ss. 35 to 36.')).toBe('See section 34 and sections 35 to 36.');
    expect(run('The letter s. was missing.')).toBe('The letter s. was missing.');
    expect(run('O. Reg. 543/06 applies.')).toBe('Ontario Regulation 543/06 applies.');
  });

  it('does not rewrite "No." as an answer, but does before a number', () => {
    expect(run('No. I disagree.')).toBe('No. I disagree.');
    expect(run('See No. 5.')).toBe('See number 5.');
  });

  it('reads a full citation inside a sentence', () => {
    expect(run('Under s. 34(1) of the Planning Act, R.S.O. 1990, c. P.13, the OLT may decide.')).toBe(
      'Under section 34, subsection 1 of the Planning Act, Revised Statutes of Ontario, 1990, chapter P 13, the O L T may decide.',
    );
  });

  it('lets later (user) layers override a pack', () => {
    const layered = compileRules([packs.planning.entries, [{ from: 'OLT', to: 'the tribunal', caseSensitive: true }]]);
    expect(applyPronunciations('The OLT ruled.', layered).text).toBe('The the tribunal ruled.');
  });

  it('all six packs can be on at once without any rule going missing', () => {
    const all = Object.values(packs).map((p) => p.entries);
    const compiled = compileRules(all);
    expect(applyPronunciations('The PSW is in the ORM; the TTC runs at 50 km/h.', compiled).text).toBe(
      'The P S W is in the O R M; the T T C runs at 50 kilometres per hour.',
    );
  });
});
