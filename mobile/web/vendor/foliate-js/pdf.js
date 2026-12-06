// Lector stub (not part of foliate-js). Upstream's pdf.js ships its own 13 MB copy of PDF.js; Lector
// reads PDFs with its own page view and never passes a PDF to foliate. view.js names this file in a
// dynamic import, so it must exist.
export const makePDF = async () => {
  throw new Error('PDFs are opened by Lector, not foliate-js');
};
