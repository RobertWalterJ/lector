// SPDX-License-Identifier: GPL-3.0-or-later
// Voice controls in the order of use: how fast, then which voice. The Natural voice walks the
// person through its one-time download in plain words. Shared by the reader's options sheet and
// Settings.
import { SPEED, PIPER, ENGINES } from '../../constants.js';
import { h } from '../../shared/dom.js';
import { t } from '../../shared/i18n.js';

let uid = 0;

const DOWNLOAD_ERRORS = {
  offline: 'naturalErr_offline',
  http: 'naturalErr_http',
  'storage-full': 'naturalErr_storage',
  'store-failed': 'naturalErr_store',
  'hash-mismatch': 'naturalErr_verify',
  'size-mismatch': 'naturalErr_verify',
  'host-not-allowed': 'naturalErr_verify',
};

/**
 * @param {{getPrefs: () => object, setPrefs: (patch: object) => void,
 *          voices: () => Promise<{uri: string, name: string, lang: string}[]>,
 *          previewSample: (engineId: string, voice: string) => void,
 *          natural: import('../../engines/piper-voice.js').PiperVoice}} o
 * @returns {{element: HTMLElement, sync: (prefs: object) => void, dispose: () => void}}
 */
export function buildVoiceControls({ getPrefs, setPrefs, voices, previewSample, natural }) {
  const n = ++uid;
  const setSpeed = (v) => {
    const speed = Math.round(Math.min(SPEED.MAX, Math.max(SPEED.MIN, v)) * 100) / 100;
    const p = getPrefs();
    setPrefs({ speed, speeds: { ...p.speeds, [p.voiceURI]: speed } });
  };

  // ---- Speed -------------------------------------------------------------------------------
  const presets = SPEED.PRESETS.map((v) =>
    h('button', { class: 'seg', text: `${v.toFixed(1)}×`, data: { v }, attrs: { type: 'button', role: 'radio' }, on: { click: () => setSpeed(v) } }));
  const out = h('output', { class: 'size-value', attrs: { 'aria-live': 'off' } });
  const fine = h('div', { class: 'size-stepper', attrs: { role: 'group', 'aria-label': t('voiceSpeedFine') } },
    h('button', { class: 'btn btn-round', text: '−', attrs: { type: 'button', 'aria-label': t('ariaDecrease', t('voiceSpeed')) }, on: { click: () => setSpeed(getPrefs().speed - SPEED.STEP) } }),
    out,
    h('button', { class: 'btn btn-round', text: '+', attrs: { type: 'button', 'aria-label': t('ariaIncrease', t('voiceSpeed')) }, on: { click: () => setSpeed(getPrefs().speed + SPEED.STEP) } }));

  // ---- Basic voice card --------------------------------------------------------------------
  const picker = h('select', { class: 'select', attrs: { id: `v${n}-picker`, 'aria-label': t('voicePicker') }, on: { change: (e) => setPrefs({ voiceURI: e.target.value, speed: getPrefs().speeds[e.target.value] ?? getPrefs().speed }) } });
  const none = h('p', { class: 'field-hint', text: t('voiceNoneFound'), attrs: { hidden: true } });
  voices().then((list) => {
    for (const v of list) picker.append(h('option', { text: `${v.name} (${v.lang})`, attrs: { value: v.uri } }));
    picker.value = list.find((v) => v.uri === getPrefs().voiceURI)?.uri ?? list[0]?.uri ?? '';
    picker.hidden = !list.length;
    none.hidden = list.length > 0;
  });
  const basicBadge = h('span', { class: 'badge badge-ok' });
  const basicUse = h('button', { class: 'btn btn-small', text: t('actionUseBasic'), attrs: { type: 'button' }, on: { click: () => setPrefs({ engine: ENGINES.SYSTEM }) } });
  const basicCard = h('div', { class: 'option-card' },
    h('div', { class: 'option-card-head' }, h('strong', { text: t('voiceBasic') }), basicBadge),
    h('p', { class: 'field-hint', text: t('voiceBasicDesc') }),
    picker, none,
    h('div', { class: 'row-actions' },
      h('button', { class: 'btn btn-small', text: t('voiceSample'), attrs: { type: 'button' }, on: { click: () => previewSample(ENGINES.SYSTEM, picker.value) } }),
      basicUse));

  // ---- Natural voice card (rebuilt whenever its state changes) -----------------------------------
  const naturalBadge = h('span', { class: 'badge' });
  const naturalBody = h('div', { class: 'stack-tight' });
  const naturalCard = h('div', { class: 'option-card' },
    h('div', { class: 'option-card-head' }, h('strong', { text: t('voiceNatural') }), naturalBadge),
    naturalBody);

  const naturalPicker = h('select', { class: 'select', attrs: { id: `v${n}-natural`, 'aria-label': t('naturalChooseVoice') },
    on: { change: (e) => { natural.setVoice(e.target.value); setPrefs({ piperVoice: e.target.value }); } } },
  PIPER.VOICES.map((v) => h('option', { text: v.gender ? t('naturalVoiceOption', t(`piperName_${v.id}`), t(`accent_${v.accent}`), t(`gender_${v.gender}`)) : t('naturalVoiceOptionNoGender', t(`piperName_${v.id}`), t(`accent_${v.accent}`)), attrs: { value: v.id } })));

  function renderNatural() {
    const p = getPrefs();
    const inUse = p.engine === ENGINES.PIPER && natural.state === 'ready';
    naturalCard.classList.toggle('selected', inUse);
    naturalBody.replaceChildren();
    naturalBadge.hidden = false;
    naturalBadge.className = 'badge';
    naturalBadge.textContent = '';
    naturalPicker.value = p.piperVoice;
    const credit = h('p', { class: 'field-hint', text: t(`piperCredit_${p.piperVoice}`) });

    switch (natural.state) {
      case 'ready': {
        naturalBadge.textContent = inUse ? t('badgeInUse') : t('badgeReady');
        naturalBadge.className = 'badge badge-ok';
        naturalBody.append(
          h('p', { class: 'field-hint', text: t('voiceNaturalReady') }),
          naturalPicker, credit,
          h('div', { class: 'row-actions' },
            h('button', { class: 'btn btn-small', text: t('voiceSample'), attrs: { type: 'button' }, on: { click: () => previewSample(ENGINES.PIPER, naturalPicker.value) } }),
            inUse ? null : h('button', { class: 'btn btn-small btn-primary', text: t('actionUseNatural'), attrs: { type: 'button' }, on: { click: () => setPrefs({ engine: ENGINES.PIPER }) } })));
        break;
      }
      case 'downloading': {
        const pct = Math.round(natural.progress * 100);
        naturalBadge.textContent = t('badgeDownloading');
        naturalBody.append(
          h('p', { class: 'field-hint', text: t('naturalDownloading', pct), attrs: { role: 'status' } }),
          h('progress', { class: 'meter', attrs: { max: 100, value: pct, 'aria-label': t('badgeDownloading') } }),
          h('div', { class: 'row-actions' }, h('button', { class: 'btn btn-small', text: t('actionCancel'), attrs: { type: 'button' }, on: { click: () => natural.cancel() } })),
          h('p', { class: 'field-hint', text: t('naturalKeepReading') }));
        break;
      }
      case 'error': {
        naturalBody.append(
          h('p', { class: 'field-error', text: t(DOWNLOAD_ERRORS[natural.error] ?? 'naturalErr_offline', natural.sizeMb), attrs: { role: 'alert' } }),
          naturalPicker,
          h('div', { class: 'row-actions' }, h('button', { class: 'btn btn-small btn-primary', text: t('actionTryAgain'), attrs: { type: 'button' }, on: { click: () => natural.download() } })),
          h('p', { class: 'field-hint', text: t('naturalKeepReading') }));
        break;
      }
      default: {
        naturalBody.append(
          h('p', { class: 'field-hint', text: t('voiceNaturalDesc', natural.sizeMb) }),
          naturalPicker, credit,
          h('div', { class: 'row-actions' }, h('button', { class: 'btn btn-small btn-primary', text: t('naturalDownload', natural.sizeMb), attrs: { type: 'button' }, on: { click: () => natural.download() } })));
      }
    }
  }

  let syncBasic;
  const offNatural = natural.on(() => { syncBasic?.(); renderNatural(); });

  const element = h('div', { class: 'voice-controls' },
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title', text: t('voiceSpeed') })),
    h('div', { class: 'segmented', attrs: { role: 'radiogroup', 'aria-label': t('voiceSpeed') } }, presets),
    fine,
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title', text: t('voiceChoose') })),
    basicCard, naturalCard);

  // The Basic voice is in use unless the Natural voice is chosen and ready, so it follows the Natural voice's state too.
  syncBasic = (p = getPrefs()) => {
    const basicInUse = !(p.engine === ENGINES.PIPER && natural.state === 'ready');
    basicCard.classList.toggle('selected', basicInUse);
    basicBadge.textContent = basicInUse ? t('badgeInUse') : t('badgeReady');
    basicUse.hidden = basicInUse;
  };
  const sync = (p) => {
    out.textContent = `${p.speed.toFixed(2)}×`;
    for (const b of presets) b.setAttribute('aria-checked', String(Math.abs(Number(b.dataset.v) - p.speed) < 0.001));
    syncBasic(p);
    renderNatural();
  };
  sync(getPrefs());
  natural.refresh();
  return { element, sync, dispose: offNatural };
}
