/* Backward-compatible facade for OnluyenMath (Node.js & Browser). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OnluyenMath = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const extract = typeof require === 'function'
    ? require('./core/content-extract')
    : root.OnluyenKit?.contentExtract;
  const matcher = typeof require === 'function'
    ? require('./core/matcher')
    : root.OnluyenKit?.matcher;
  const promptBuilder = typeof require === 'function'
    ? require('./core/prompt-builder')
    : root.OnluyenKit?.promptBuilder;

  return {
    readContent: extract.readContent,
    canonicalize: matcher.canonicalize,
    compare: matcher.compare,
    softCompare: matcher.softCompare,
    similarityScore: matcher.similarityScore,
    text: extract.text,
    toPromptContent: matcher.toPromptContent,
    splitPrompt: promptBuilder.splitPrompt,
    inspectPromptSources: extract.inspectPromptSources,
    metadata: extract.metadata,
    combine: extract.combine,
    sourceFingerprint: matcher.sourceFingerprint,
    exactSourceMatch: extract.exactSourceMatch,
    resolveChoice: matcher.resolveChoice,
    verifyChoice: matcher.verifyChoice,
    signature: matcher.signature,
    hasSourceContent: matcher.hasSourceContent,
    losslessChoiceText: matcher.losslessChoiceText,
    validateExam: matcher.validateExam,
    matchReport: matcher.matchReport,
    errorCode: matcher.errorCode
  };
});
