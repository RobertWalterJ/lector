import { describe, it, expect } from 'vitest';
import { splitSentences, ABBREVIATIONS } from '../src/playback/sentences.js';

const split = (t) => splitSentences(t).map((s) => t.slice(s.start, s.end));

// One fixture per table entry: [text that must stay ONE sentence, text where the break must stay].
const FIXTURES = {
  's.': ['See s. 34(1) of the Act for details.', 'The report is dated 2024 and cites s. The next sentence starts here.'],
  'ss.': ['Read ss. 34 to 36 carefully.', 'Refer to the two ss. Then continue.'],
  'o. reg.': ['O. Reg. 543/06 governs this matter.', null],
  'no.': ['Application No. 21 123456 was filed.', 'Is it approved? No. The decision is pending.'],
  'nos.': ['See Nos. 4 and 5 below.', 'There were many of them, see the Nos. Then stop.'],
  'e.g.': ['Uses, e.g. offices, are permitted.', null],
  'i.e.': ['The height, i.e. 12 storeys, is fixed.', null],
  'etc.': ['Shops, cafes, etc. are permitted.', 'It allows shops, cafes, etc. The Board disagreed.'],
  'approx.': ['The site is approx. 2 ha in size.', 'Sizes are given as approx. The Board disagreed.'],
  'st.': ['The site is on St. Clair Avenue.', null],
  'ave.': ['The site fronts Dufferin Ave. and the rail corridor.', 'The site is on Dufferin Ave. The rail corridor is nearby.'],
  'rd.': ['The site is on Weston Rd. W. near the rail line.', 'The site is on Weston Rd. The rail corridor is nearby.'],
  'dr.': ['Dr. Smith presented the evidence.', null],
  'mr.': ['Mr. Jones objected to the proposal.', null],
  'ms.': ['Ms. Lee represented the City.', null],
  'inc.': ['Acme Inc. is the applicant.', 'The applicant is Acme Inc. The City disagreed.'],
  'ltd.': ['Acme Ltd. is the owner.', 'The owner is Acme Ltd. The City disagreed.'],
  'fig.': ['See Fig. 3 for the site plan.', null],
  'p.': ['This is shown on p. 12 of the report.', 'He pointed to the letter p. The next letter was q.'],
  'pp.': ['See pp. 12-14 of the report.', 'He pointed to the letters pp. The next were qq.'],
  'c.': ['See R.S.O. 1990, c. P.13 for details.', null],
  'sched.': ['See Sched. 9 of the Act.', 'It was on the sched. The next item began.'],
  'para.': ['See para. 3 of the decision.', 'He read the para. The next began.'],
  'paras.': ['See paras. 3 to 5 below.', 'He read the paras. Then he left.'],
  'subs.': ['See subs. 2 of the section.', 'It was called subs. The rest followed.'],
  'sec.': ['See sec. 12 for details.', 'Wait one sec. Then continue.'],
  'cl.': ['See cl. 4 of the agreement.', 'It was the final cl. Then came the signature.'],
  'reg.': ['See Reg. 123 for details.', 'He did not reg. The next one did.'],
  'v.': ['Smith v. Jones was decided in 1990.', null],
  'et al.': ['Smith et al. found a result.', 'The authors were Smith et al. The study was large.'],
  'et seq.': ['See s. 34 et seq. for more.', 'See s. 34 et seq. The next section is long.'],
  'vol.': ['See vol. 4 of the series.', 'It was the last vol. The next began.'],
  'vols.': ['See vols. 4 and 5.', 'It was all the vols. Then they left.'],
  'ch.': ['See ch. 7 for more.', 'I read the ch. The next was long.'],
  'chs.': ['See chs. 7 and 8.', 'I read the chs. The next was long.'],
  'figs.': ['See Figs. 3 and 4 for the plans.', null],
  'cf.': ['See cf. Smith for the contrary view.', null],
  'viz.': ['The tribunal, viz. the OLT, ruled.', null],
  'esp.': ['It matters, esp. Smith, here.', null],
  'ibid.': ['See ibid. 12 for the point.', 'It is cited in ibid. The next cite follows.'],
  'n.d.': ['Smith, n.d. is undated.', 'It is cited as Smith, n.d. The next is dated.'],
  'ont.': ['Toronto, Ont. is the capital.', 'She lives in Toronto, Ont. The city is large.'],
  'co.': ['Acme Co. is the owner.', 'The owner is Acme Co. The City disagreed.'],
  'corp.': ['Acme Corp. is the owner.', 'The owner is Acme Corp. The City disagreed.'],
  'dept.': ['The Dept. of Planning replied.', 'It was sent to the Dept. The reply was late.'],
  'govt.': ['The Govt. of Ontario replied.', 'It was sent to the Govt. The reply was late.'],
  'blvd.': ['The site is on Eglinton Blvd. West near the line.', 'The site is on Eglinton Blvd. The line is near.'],
  'hwy.': ['The site fronts Hwy. 8 and the rail line.', 'The site fronts the Hwy. The line is near.'],
  'pkwy.': ['The site is on Don Valley Pkwy. West of the line.', 'The site is on the Pkwy. The line is near.'],
  'cres.': ['The site is on Delaney Cres. West of the line.', 'The site is on Delaney Cres. The line is near.'],
};

describe('abbreviation table', () => {
  it('has one fixture per entry', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual(ABBREVIATIONS.map((a) => a.abbr).sort());
  });

  for (const [abbr, [joined, broken]] of Object.entries(FIXTURES)) {
    it(`${abbr} does not end a sentence where it should not`, () => {
      expect(split(joined)).toEqual([joined]);
    });
    if (broken) {
      it(`${abbr} may still end a sentence where it should`, () => {
        expect(split(broken).length).toBeGreaterThan(1);
      });
    }
  }
});

describe('splitSentences', () => {
  it('splits ordinary sentences and returns trimmed offsets', () => {
    const text = '  First one.  Second one?  Third one! ';
    const parts = splitSentences(text);
    expect(parts.map((p) => text.slice(p.start, p.end))).toEqual(['First one.', 'Second one?', 'Third one!']);
  });

  it('loses no text between sentences', () => {
    const text = 'Dr. Smith said e.g. this. Then Mr. Jones left. See s. 34 for more.';
    const joined = split(text).join(' ');
    expect(joined.replace(/\s+/g, ' ')).toBe(text);
  });

  it('returns nothing for empty input', () => {
    expect(splitSentences('   ')).toEqual([]);
  });
});
