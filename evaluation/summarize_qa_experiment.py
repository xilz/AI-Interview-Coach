"""Summarize the checkpoint without model calls."""
from collections import Counter
import json
from pathlib import Path
import statistics
import sys


def number(value):
    return 'N/A' if value is None else f'{value:.3f}'


def total(values):
    known = [value for value in values if value is not None]
    return f'{sum(known):.0f} ({len(known)}/{len(values)})' if known else 'N/A'


def semantic(rows, metric):
    values = [row['result']['semantic'][metric] for row in rows if row['result']['semantic']]
    values = [value for value in values if value is not None]
    return f'{number(statistics.mean(values) if values else None)} (n={len(values)}/{len(rows)})'


def summarize(data):
    print('# Q&A Extraction 真实模型对照')
    print(f"\n实验时间 {data['started_at']} — {data.get('finished_at', data.get('stopped_at', '进行中'))}。HEAD `{data['head']}`。"
          f"供应商调用 {data['calls']}/{data['max_calls']}。参数 `{json.dumps(data['parameters'])}`。源码 SHA-256 见归档。")
    print('\n## 协议汇总\n')
    print('| 协议 | 首次通过 | 最终通过 | 发生重试 | 结构校验失败 / 请求 | 角色准确率 | 分组 F1 | 原文覆盖率 | 面向参考问答的覆盖率 | 输入 Token | 输出 Token | 请求平均耗时 ms |')
    print('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    rows = [row for row in data['samples'] if 'result' in row]
    for protocol in ('legacy', 'ids', 'unit'):
        selected = [row for row in rows if row['protocol'] == protocol]
        attempts = [attempt for row in selected for attempt in row['attempts']]
        rates = [sum(bool(row['result'][key]) for row in selected) for key in ('first_attempt_success', 'success', 'retries')]
        validations = sum(len(row['result']['validation_error_categories']) for row in selected)
        latencies = [attempt['latency_ms'] for attempt in attempts if attempt['latency_ms'] is not None]
        coverage = [row['result']['qa_coverage'] for row in selected if row['result']['success']]
        cells = [protocol, *(f'{rate}/{len(selected)}' for rate in rates), f'{validations}/{len(attempts)}',
                 *(semantic(selected, metric) for metric in ('role_accuracy', 'grouping_pairwise_f1')),
                 f'{number(statistics.mean(coverage) if coverage else None)} (n={len(coverage)}/{len(selected)})',
                 semantic(selected, 'reference_qa_coverage'),
                 *(total([attempt[key] for attempt in attempts]) for key in ('input_tokens', 'output_tokens')),
                 number(statistics.mean(latencies) if latencies else None)]
        print('| ' + ' | '.join(cells) + ' |')
    print('\n语义指标对校验通过的样本做宏平均，分母单独列明。Token 合计附有实际提供数据的请求数。')
    print('\n## 逐样本结果\n')
    print('| 协议 | 样本 | 重试次数 | 逐次校验 | 角色准确率 | 分组 F1 | 原文覆盖率 | 输入 Token | 输出 Token | 延迟 ms |')
    print('|---|---|---:|---|---:|---:|---:|---:|---:|---:|')
    for row in rows:
        result = row['result']
        scores = result['semantic'] or {}
        cells = [row['protocol'], row['sample'], str(result['retries']), ', '.join(check or 'N/A' for check in result['attempt_validation']),
                 number(scores.get('role_accuracy')), number(scores.get('grouping_pairwise_f1')),
                 number(result['qa_coverage']) if result['success'] else 'N/A',
                 *(' / '.join(str(attempt[key]) if attempt[key] is not None else 'N/A' for attempt in row['attempts'])
                   for key in ('input_tokens', 'output_tokens', 'latency_ms'))]
        print('| ' + ' | '.join(cells) + ' |')
    print('\n失败类别汇总：', dict(Counter(category for row in rows for category in row['result']['validation_error_categories'])))


if __name__ == '__main__':
    summarize(json.loads(Path(sys.argv[1]).read_text()))
