(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.registry = mod;
    root.OnluyenKit.adapters.getActiveAdapter = mod.getActiveAdapter;
    root.OnluyenKit.adapters.getAdapterByName = mod.getAdapterByName;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const docx = typeof require === 'function' ? require('./docx') : root.OnluyenKit?.adapters?.docx;
  const practice = typeof require === 'function' ? require('./practice') : root.OnluyenKit?.adapters?.practice;
  const stepSchool = typeof require === 'function' ? require('./step-school') : root.OnluyenKit?.adapters?.stepSchool;
  const history = typeof require === 'function' ? require('./history') : root.OnluyenKit?.adapters?.history;
  const mathplay = typeof require === 'function' ? require('./mathplay') : root.OnluyenKit?.adapters?.mathplay;

  function getActiveAdapter() {
    if (docx.matches()) return docx;
    if (practice.matches()) return practice;
    return stepSchool;
  }

  function getAdapterByName(name) {
    return { docx, practice, 'step-school': stepSchool, stepSchool, history, mathplay }[name] || null;
  }

  return {
    getActiveAdapter,
    getAdapterByName,
    docx,
    practice,
    stepSchool,
    history,
    mathplay
  };
});
