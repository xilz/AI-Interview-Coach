"""Compare archived Sprint 1 responses with current offline validation."""
import json
from pathlib import Path
import sys
from compare_qa_extraction import replay
from qa_dataset import SAMPLES

ROOT = Path(__file__).resolve().parent
CASES = {'mixed_unit', 'repeated'}


def score(transcript, reference, result):
    def offsets(spans):
        return {i for span in spans for i in range(span['start'], span['end']) if not transcript[i].isspace()}

    def rate(numerator, denominator):
        return len(numerator & denominator) / len(denominator) if denominator else None

    if not result['success']:
        return None
    turns = [span for group in result['groups'] for span in group]
    negatives = [span for span in reference if span['role'] == 'candidate'
                 and transcript[span['start']:span['end']].rstrip().endswith('没有。')]
    negative_offsets = set()
    for span in negatives:
        end = span['start'] + len(transcript[span['start']:span['end']].rstrip())
        negative_offsets.update(range(end - len('没有。'), end))
    candidate = offsets(result['eligible_candidate_spans'])
    gold_candidate = offsets([span for span in reference if span['role'] == 'candidate'])
    mixed = offsets([span for span in reference if span['role'] == 'unknown'])
    return {'negative_retention': rate(offsets(turns), negative_offsets),
            'mixed_attributed_candidate': rate(offsets([span for span in turns if span['role'] == 'candidate']), mixed),
            'eligible_candidate_coverage': rate(candidate, gold_candidate),
            'role_accuracy': result['semantic']['role_accuracy']}


if __name__ == '__main__':
    archive_path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'results/qwen-plus-2026-11-29/experiment.json'
    archive = json.loads(archive_path.read_text())
    output = []
    for name, transcript, reference in SAMPLES:
        if name not in CASES:
            continue
        row = next(row for row in archive['samples'] if row['protocol'] == 'ids' and row['sample'] == name)
        result = replay(transcript, 'ids', row['attempts'], reference)
        output.append({'sample': name, 'captured_result': row['result']['semantic'],
                       'current_validation': result['attempt_validation'],
                       'current_success': result['success'], 'current_metrics': score(transcript, reference, result),
                       'captured_token_latency': result['captured_provider_metrics']})
    print(json.dumps(output, ensure_ascii=False, indent=2))
