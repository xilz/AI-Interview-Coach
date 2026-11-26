import unittest
from qa_grouping import prepare_groups, attach_groups, clean_display, GROUPING_INSTRUCTIONS

class GroupingTests(unittest.TestCase):
    def group(self, transcript, quotes, status='inferred'):
        return {'question': '主题概括', 'answer': '不可信模型回答', 'role_status': status, 'subtopics': ['插件'], 'turns': [{'role': role, 'quote': quote, 'start': transcript.index(quote)} for role, quote in quotes]}

    def test_followups_and_different_topics(self):
        quotes=[('interviewer','用过Vite吗？'),('candidate','嗯，没有做过插件。'),('interviewer','了解插件机制吗？'),('candidate','呃，不知道。'),('interviewer','说说数据库？'),('candidate','不确定。')]
        transcript='\n'.join(q for _,q in quotes)
        pairs=[self.group(transcript,quotes[:4]),self.group(transcript,quotes[4:])]
        groups=prepare_groups({'qa_pairs':pairs},transcript)['qa_pairs']
        self.assertEqual(len(groups),2)
        self.assertEqual(groups[0]['answer'],'没有做过插件。\n不知道。')
        self.assertEqual(groups[0]['turns'],pairs[0]['turns'])
        self.assertNotIn('了解插件',groups[0]['answer'])
        self.assertEqual(groups[1]['answer'],'不确定。')

    def test_unknown_never_evaluated(self):
        transcript='问？\n可能是回答'
        pair=self.group(transcript,[('interviewer','问？'),('unknown','可能是回答')])
        groups=prepare_groups({'qa_pairs':[pair]},transcript)['qa_pairs']
        self.assertEqual(groups[0]['answer'],'')
        result=attach_groups({'qa_analysis':[]},groups)
        self.assertEqual(result['qa_analysis'][0]['role_status'],'uncertain')

    def test_bad_offsets_and_reversed_turns_rejected(self):
        pair=self.group('问？答。',[('interviewer','问？'),('candidate','答。')])
        pair['turns'].reverse()
        with self.assertRaises(ValueError): prepare_groups({'qa_pairs':[pair]},'问？答。')

    def test_legacy_output_safe_and_no_mutation(self):
        old={'qa_pairs':[{'question':'问','answer':'答'}]}
        new=prepare_groups(old,'问答')
        self.assertEqual(old['qa_pairs'][0]['answer'],'答')
        self.assertEqual(new['qa_pairs'][0]['role_status'],'uncertain')

    def test_cleanup_preserves_meaning(self):
        self.assertEqual(clean_display('嗯，呃，哦，没有做过，这个方案我不确定。'),'没有做过，这个方案我不确定。')
        self.assertIn('不同主题必须另组', GROUPING_INSTRUCTIONS)
