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

    def test_recovers_offsets_in_mixed_language_followups(self):
        transcript = '😀 做过吗？\n嗯，没有做过。\nAre you sure?\n不确定。'
        pair = self.group(transcript, [
            ('interviewer', '做过吗？'), ('candidate', '嗯，没有做过。'),
            ('interviewer', 'Are you sure?'), ('candidate', '不确定。'),
        ])
        for turn in pair['turns']:
            turn['start'] += 1
        pair['turns'][1]['quote'] = '  嗯，没有做过。  '
        result = prepare_groups({'qa_pairs': [pair]}, transcript)['qa_pairs'][0]
        self.assertEqual(result['answer'], '没有做过。\n不确定。')
        for turn in result['turns']:
            self.assertEqual(transcript[turn['start']:turn['start'] + len(turn['quote'])], turn['quote'])
        self.assertEqual(pair['turns'][1]['quote'], '  嗯，没有做过。  ')

    def test_repeated_quotes_are_resolved_by_global_order(self):
        transcript = '做过吗？\n没有。\n会了吗？\n没有。'
        pairs = [
            self.group(transcript, [('interviewer', '做过吗？'), ('candidate', '没有。')]),
            self.group(transcript, [('interviewer', '会了吗？'), ('candidate', '没有。')]),
        ]
        for pair in pairs:
            for turn in pair['turns']:
                turn.pop('start')
        groups = prepare_groups({'qa_pairs': pairs}, transcript)['qa_pairs']
        self.assertEqual([group['turns'][1]['start'] for group in groups],
                         [transcript.find('没有。'), transcript.rfind('没有。')])

    def test_ambiguous_repeated_quotes_need_an_anchor(self):
        transcript = '问？\n对。\n对。'
        pair = self.group(transcript, [('interviewer', '问？'), ('candidate', '对。')])
        pair['turns'][1].pop('start')
        with self.assertLogs('qa_grouping', level='WARNING') as captured, self.assertRaises(ValueError):
            prepare_groups({'qa_pairs': [pair]}, transcript)
        self.assertIn('category=ambiguous_match', captured.output[0])
        self.assertIn('candidate_count=2', captured.output[0])
        self.assertNotIn('对。', captured.output[0])
        pair['turns'][1]['start'] = transcript.rfind('对。')
        self.assertEqual(prepare_groups({'qa_pairs': [pair]}, transcript)['qa_pairs'][0]['turns'],
                         pair['turns'])

    def test_unrecoverable_punctuation_fabrication_overlap_and_global_order(self):
        transcript = '问题？\n没有做过。'
        for quote in ('没有做过！', '已经做过。'):
            with self.subTest(quote=quote), self.assertLogs('qa_grouping', level='WARNING') as captured:
                pair = self.group(transcript, [('interviewer', '问题？'), ('candidate', '没有做过。')])
                pair['turns'][1]['quote'] = quote
                with self.assertRaises(ValueError):
                    prepare_groups({'qa_pairs': [pair]}, transcript)
                self.assertIn('category=missing_text', captured.output[0])
                self.assertNotIn(quote, captured.output[0])

        overlap = self.group(transcript, [('interviewer', '问题？'), ('candidate', '题？')])
        reversed_groups = [self.group(transcript, [('candidate', '没有做过。')]),
                           self.group(transcript, [('interviewer', '问题？')])]
        for pairs, category in [([overlap], 'overlap'), (reversed_groups, 'out_of_order')]:
            with self.subTest(category=category), self.assertLogs('qa_grouping', level='WARNING') as captured:
                with self.assertRaises(ValueError):
                    prepare_groups({'qa_pairs': pairs}, transcript)
                self.assertIn(f'category={category}', captured.output[0])

    def test_long_mixed_transcript_recovers_unique_horizontal_whitespace_verbatim(self):
        filler = ('嗯。\n对。\n' * 3000)
        original = 'I did not\u00a0\tuse Vite 😀。'
        transcript = filler + '用过吗？\n' + original + '\nWhy?\n不确定。'
        pair = self.group(transcript, [('interviewer', '用过吗？'), ('candidate', original),
                                      ('interviewer', 'Why?'), ('candidate', '不确定。')])
        for turn in pair['turns']:
            turn.pop('start')
        pair['turns'][1]['quote'] = 'I did not use Vite 😀。'
        result = prepare_groups({'qa_pairs': [pair]}, transcript)['qa_pairs'][0]
        self.assertEqual(result['turns'][1]['quote'], original)
        self.assertEqual(result['turns'][1]['start'], transcript.index(original))
        self.assertEqual(result['source_answer'], original + '\n不确定。')

    def test_whitespace_repair_refuses_multiple_candidates_and_cross_line_merge(self):
        for transcript, category in [('A  B\nA\tB', 'ambiguous_whitespace'), ('A\nB', 'missing_text')]:
            turn = {'role': 'candidate', 'quote': 'A B'}
            pair = {'turns': [turn], 'answer': 'model answer'}
            with self.subTest(category=category), self.assertLogs('qa_grouping') as logs, self.assertRaises(ValueError):
                prepare_groups({'qa_pairs': [pair]}, transcript)
            self.assertIn('category=' + category, logs.output[0])
            self.assertNotIn('A B', logs.output[0])

    def test_uncovered_text_is_diagnosed_and_duplicate_turn_is_rejected(self):
        transcript = '问？\n嗯。\n答。'
        pair = self.group(transcript, [('interviewer', '问？'), ('candidate', '答。')])
        with self.assertLogs('qa_grouping', level='INFO') as logs:
            prepare_groups({'qa_pairs': [pair]}, transcript)
        self.assertIn('category=unreferenced_text', logs.output[0])
        self.assertNotIn('嗯。', logs.output[0])
        pair['turns'].append(pair['turns'][-1].copy())
        with self.assertLogs('qa_grouping') as logs, self.assertRaises(ValueError):
            prepare_groups({'qa_pairs': [pair]}, transcript)
        self.assertIn('category=overlap', logs.output[0])

    def test_unsupported_ids_do_not_substitute_for_source_and_invalid_offset_is_ignored(self):
        transcript = '问？\n答。'
        pair = self.group(transcript, [('interviewer', '问？'), ('candidate', '答。')])
        pair['turns'][1]['start'] = 999
        resolved = prepare_groups({'qa_pairs': [pair]}, transcript)['qa_pairs'][0]
        self.assertEqual(resolved['turns'][1]['start'], transcript.index('答。'))
        pair['turns'][1] = {'role': 'candidate', 'unit_id': '999', 'range': [0, 999]}
        with self.assertLogs('qa_grouping') as logs, self.assertRaises(ValueError):
            prepare_groups({'qa_pairs': [pair]}, transcript)
        self.assertIn('category=missing_text', logs.output[0])
