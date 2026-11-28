import json
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
import main
from reconstruction import ReconstructionRequest, parse_result, prompt_for

class RefinementTests(unittest.TestCase):
    def sample(self):
        return dict(structuredAnswer='先概括。\n\n第一，说明 `this`。', conciseAnswer='主要区别是绑定方式。', revisionReasons=['建立框架', '删除重复', '补充构造机制'])

    def test_endpoint_context_for_groundedness_cases(self):
        cases = {
            'sparse': '我之前主要使用 Vite，也了解 Webpack。',
            'negative': '我没有使用过 Webpack，只了解它的基本概念。',
            'uncertain': '我好像配置过代码分割，但具体配置记不清了。',
            'project_without_metric': '我在团队后台使用 Vite，并负责配置开发环境。',
            'project_with_metric': '我在团队后台用 Vite 配置路由懒加载，构建报告显示首屏 JS 从 400 KB 降到 300 KB。',
            'contaminated_feedback': '我主要使用 Vite。',
        }
        with TestClient(main.app) as client:
            for name, answer in cases.items():
                with self.subTest(case=name):
                    context = dict(question='前端构建工具使用情况？', answer=answer, role='前端工程师', jd='需要 Webpack 迁移经验')
                    request = dict(context, questionId='q1')
                    if name == 'contaminated_feedback':
                        context['round'] = request['round'] = 'Round 2'
                        request['feedback'] = json.dumps({'example': '主导遗留 CRM 迁移，首屏 JS 降低 35%。'}, ensure_ascii=False)
                    # A fixture for the JSON contract, independent of model grounding quality.
                    with patch.object(main, 'call_llm', return_value=json.dumps(self.sample())) as model:
                        response = client.post('/api/interviews/reconstruct', json=request)
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json(), dict(self.sample(), questionId='q1'))
                    model.assert_called_once()
                    self.assertEqual(model.call_args.kwargs, {'stage': 'reconstruction', 'json_mode': True})
                    prompt = model.call_args.args[0]
                    self.assertEqual(json.loads(prompt.split('上下文：', 1)[1]), context)
                    self.assertNotIn('CRM', prompt)
                    self.assertNotIn('35%', prompt)

    def test_endpoint_handles_model_errors_and_invalid_output(self):
        request = dict(questionId='q1', question='问题', answer='回答')
        with TestClient(main.app) as client, patch.object(main, 'call_llm') as model:
            response = client.post('/api/interviews/reconstruct', json=dict(request, answer='  '))
            self.assertEqual(response.status_code, 422)
            model.assert_not_called()
            model.side_effect = ['{}', RuntimeError('private provider error')]
            for _ in range(2):
                response = client.post('/api/interviews/reconstruct', json=request)
                self.assertEqual(response.status_code, 502)
                self.assertEqual(response.json(), {'detail': '回答优化暂时失败，请重试。'})

    def test_invalid_outputs(self):
        for raw in ['not json', '{}', json.dumps({**self.sample(), 'conciseAnswer': '   '}), json.dumps({**self.sample(), 'revisionReasons': ['one']}), json.dumps({**self.sample(), 'structuredAnswer': 4}), json.dumps({**self.sample(), 'extra': 'unexpected'})]:
            with self.assertRaises(ValueError): parse_result(raw)

    def test_invalid_inputs(self):
        for field in ['answer', 'question', 'questionId']:
            data = dict(questionId='q1', question='问题', answer='回答'); data[field] = ''
            with self.assertRaises(ValueError): ReconstructionRequest(**data)

    def test_prompt_constraints(self):
        prompt = prompt_for(ReconstructionRequest(questionId='q1', question='问题', answer='回答'))
        for text in [
            '唯一事实来源', '三个字段共用同一事实规则', '仅用于确定回答重点',
            '保留明确否定、不确定性和能力边界', '不能将“了解”升级为“使用过”',
            '不推算缺失指标', '30–45秒是建议目标，信息不足时允许更短',
            '待补充', '确认后可补充', '通用知识建议', '用非第一人称措辞',
            '不要把待确认事项或模型新增内容当作已发生事实',
        ]:
            self.assertIn(text, prompt)
