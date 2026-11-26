import json
import unittest
from unittest.mock import Mock
from reconstruction import ReconstructionRequest, parse_result, prompt_for

class RefinementTests(unittest.TestCase):
    def sample(self):
        return dict(structuredAnswer='先概括。\n\n第一，说明 `this`。', conciseAnswer='主要区别是绑定方式。', revisionReasons=['建立框架', '删除重复', '补充构造机制'])

    def test_one_response_contains_three_fields(self):
        model = Mock(return_value=json.dumps(self.sample()))
        data = ReconstructionRequest(questionId='q1', question='区别？', answer='this 不同')
        result = parse_result(model(prompt_for(data)))
        model.assert_called_once()
        self.assertEqual(result, self.sample())

    def test_invalid_outputs(self):
        for raw in ['not json', '{}', json.dumps({**self.sample(), 'conciseAnswer': '   '}), json.dumps({**self.sample(), 'revisionReasons': ['one']}), json.dumps({**self.sample(), 'structuredAnswer': 4})]:
            with self.assertRaises(ValueError): parse_result(raw)

    def test_invalid_inputs(self):
        for field in ['answer', 'question', 'questionId']:
            data = dict(questionId='q1', question='问题', answer='回答'); data[field] = ''
            with self.assertRaises(ValueError): ReconstructionRequest(**data)

    def test_prompt_constraints(self):
        prompt = prompt_for(ReconstructionRequest(questionId='q1', question='问题', answer='回答'))
        for text in ['30–45秒', '新增了什么', 'ASR', '[[Construct]]', '不编造', '不要机械三点式', '150–300', 'Markdown 空行', '加粗短句', '每条仅解释一个具体变化']:
            self.assertIn(text, prompt)
