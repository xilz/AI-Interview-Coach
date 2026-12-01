"""Hand-authored synthetic text and reference roles/groups, never user records."""


def sample(name, blocks):
    transcript = ''
    reference = []
    for text, role, group in blocks:
        start = len(transcript)
        transcript += text
        reference.append({'start': start, 'end': len(transcript), 'role': role, 'group': group})
    return name, transcript, reference


SAMPLES = [
    sample('simple', [('你好。\n', 'skipped', None), ('你做了什么？\n', 'interviewer', 1),
                      ('我修复了路由。', 'candidate', 1)]),
    sample('followups', [('用什么框架？', 'interviewer', 1), ('Vite。', 'candidate', 1),
                         ('为什么？', 'interviewer', 1), ('开发服务器更快。', 'candidate', 1),
                         ('如何监控？', 'interviewer', 2), ('记录加载耗时。', 'candidate', 2)]),
    sample('repeated', [('做过吗？', 'interviewer', 1), ('嗯。' * 25 + '没有。', 'candidate', 1),
                        ('配置过吗？', 'interviewer', 2), ('嗯。' * 25 + '没有。', 'candidate', 2)]),
    sample('rapid_switches', [('完成了吗？', 'interviewer', 1), ('没有。', 'candidate', 1),
                              ('缺什么？', 'interviewer', 1), ('测试。', 'candidate', 1),
                              ('谁负责？', 'interviewer', 1), ('我。', 'candidate', 1)]),
    sample('unpunctuated', [('请讲一次发布过程\n', 'interviewer', 1),
                            ('我先核对数据再通知同事最后记录变更 ' * 40, 'candidate', 1)]),
    sample('mixed_unit', [('这个项目用了什么？', 'interviewer', 1),
                          ('首先谁负责 我不确定是同事还是我', 'unknown', 1)]),
    sample('bilingual_negation', [('Did you deploy it?\n', 'interviewer', 1),
                                  ('没有 deploy 😀。I only tested it locally.', 'candidate', 1)]),
    sample('long', [('请描述发布过程？\n', 'interviewer', 1),
                    ('我检查日志和变更记录再通知团队。' * 400 + '\n', 'candidate', 1),
                    ('遇到过回滚吗？', 'interviewer', 1), ('没有，但准备了预案。', 'candidate', 1)]),
]
