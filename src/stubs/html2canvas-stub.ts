// Stub: html2canvas is not needed (we only use jsPDF.addImage with data URLs).
// This stub prevents jsPDF's transitive import from pulling in the 200KB library.
const html2canvas = async () => {
  throw new Error('html2canvas is not available. Use addImage() with a data URL instead.');
};

export default html2canvas;
