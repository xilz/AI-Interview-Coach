/* Paste into DevTools on the app's original browser origin. No automatic export. */
(() => {
  const columns = ['sample_id', 'evaluation_target', 'question_type', 'target_role', 'question', 'original_answer', 'feedback', 'structured_answer', 'concise_answer', 'revision_reasons', 'accuracy', 'groundedness', 'actionability', 'readability', 'personalization', 'evaluation_notes', 'issue_tags', 'evaluator', 'evaluated_at', 'version_notes'];
  const text = v => typeof v === 'string' ? v : '';
  function rowsFor(record, selections) {
    const qa = record.analysis?.qa_analysis;
    if (!Array.isArray(qa)) throw new Error('该记录没有逐题分析');
    return selections.flatMap(({ questionNumber, sampleId, questionType = '' }) => {
      if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > qa.length || !sampleId?.trim()) throw new Error('请填写有效的题号（从1开始）和 sampleId');
      const index = questionNumber - 1;
      const item = qa[index];
      const question = text(item.question), answer = text(item.answer);
      const saved = record.reconstructions?.[JSON.stringify([index, question, answer])];
      const valid = saved && typeof saved.structuredAnswer === 'string' && typeof saved.conciseAnswer === 'string' && Array.isArray(saved.revisionReasons);
      const feedback = JSON.stringify({ summary: item.summary || item.analysis || '', improvements: item.improvements || [], areas_to_improve: item.areas_to_improve || [], suggested_improvement: item.suggested_improvement || '', dimensions: item.dimensions || {} }, null, 2);
      const base = Object.fromEntries(columns.map(c => [c, '']));
      Object.assign(base, { sample_id: sampleId, question_type: questionType, target_role: text(record.role), question, original_answer: answer, feedback, structured_answer: valid ? saved.structuredAnswer : '', concise_answer: valid ? saved.conciseAnswer : '', revision_reasons: valid ? saved.revisionReasons.join('\n') : '' });
      return ['feedback', 'answer_refinement'].map(target => ({ ...base, evaluation_target: target, evaluation_notes: target === 'answer_refinement' && !valid ? '缺少新版回答优化结果，暂不评分' : '' }));
    });
  }
  function csv(rows) {
    // Neutralize spreadsheet formula execution without changing IndexedDB data.
    const cell = value => '"' + String(value ?? '').replace(/^[\s]*[=+@-]/, m => "'" + m).replaceAll('"', '""') + '"';
    return '\uFEFF' + [columns, ...rows.map(row => columns.map(c => row[c]))].map(row => row.map(cell).join(',')).join('\r\n');
  }
  async function exportSelected(interviewId, selections) {
    if (typeof interviewId !== 'string' || !interviewId.trim() || !Array.isArray(selections) || !selections.length) throw new Error('必须明确指定 interviewId 和题目选择');
    if (new Set(selections.map(s => s.sampleId)).size !== selections.length || new Set(selections.map(s => s.questionNumber)).size !== selections.length) throw new Error('sampleId 和题号不可重复');
    // Inventory only database metadata; never create/upgrade a missing database.
    if (!indexedDB.databases) throw new Error('浏览器不支持安全数据库检查，请使用手动复制方式');
    const existing = (await indexedDB.databases()).find(d => d.name === 'ai-interview-coach');
    if (!existing) throw new Error('当前浏览器来源没有数据库，请检查域名和端口');
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(existing.name, existing.version);
      req.onupgradeneeded = () => { req.transaction.abort(); reject(new Error('拒绝创建或升级数据库')); };
      req.onerror = () => reject(new Error('无法读取本地数据库'));
      req.onsuccess = () => resolve(req.result);
    });
    try {
      const record = await new Promise((resolve, reject) => {
        const req = db.transaction('interviews', 'readonly').objectStore('interviews').get(interviewId);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new Error('读取失败'));
      });
      if (!record) throw new Error('找不到指定面试');
      const rows = rowsFor(record, selections);
      const url = URL.createObjectURL(new Blob([csv(rows)], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a'); a.href = url; a.download = 'evaluation-selected.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return `已导出 ${selections.length} 题、${rows.length} 条待评分记录；未读取其他面试。`;
    } finally { db.close(); }
  }
  globalThis.afterviewEvaluation = { exportSelected, rowsFor, csv, columns };
})();
