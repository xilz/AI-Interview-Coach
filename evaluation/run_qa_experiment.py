"""Run the authorized eight-sample experiment and checkpoint each provider response."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import subprocess
from time import perf_counter
from unittest.mock import patch
from zoneinfo import ZoneInfo

from dashscope.api_entities import http_request

from compare_qa_extraction import extract, main, replay, SAMPLES


def now():
    return datetime.now(ZoneInfo('Asia/Shanghai')).isoformat()


def run(destination, protocols=('legacy', 'ids', 'unit'), samples=SAMPLES):
    if not main.dashscope.api_key:
        raise SystemExit('DASHSCOPE_API_KEY is not configured')
    root = Path(__file__).resolve().parents[1]
    files = ['backend/main.py', 'backend/qa_grouping.py', 'backend/qa_units.py',
             *[str(path.relative_to(root)) for path in (root / 'evaluation').glob('*.py')]]
    params = {'model': 'qwen-plus', 'result_format': 'message', 'response_format': {'type': 'json_object'}}
    max_calls = 2 * len(protocols) * len(samples)
    run_data = {
        'started_at': now(), 'head': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip(),
        'source_sha256': {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in sorted(files)},
        'parameters': params, 'max_calls': max_calls, 'calls': 0, 'samples': [],
    }
    destination.mkdir(parents=True, exist_ok=False)
    output = destination / 'experiment.json'

    def save():
        temporary = output.with_suffix('.tmp')
        temporary.write_text(json.dumps(run_data, ensure_ascii=False, indent=2))
        temporary.replace(output)

    for protocol in protocols:
        for sample, transcript, reference in samples:
            record = {'protocol': protocol, 'sample': sample, 'attempts': []}
            run_data['samples'].append(record)

            def provider(prompt, **_):
                if run_data['calls'] >= max_calls:
                    raise RuntimeError('call_budget_exhausted')
                run_data['calls'] += 1
                attempt = {'started_at': now(), 'response': None, 'input_tokens': None,
                           'output_tokens': None, 'latency_ms': None}
                record['attempts'].append(attempt)
                save()
                started = perf_counter()
                try:
                    # Transport retries would bypass the experiment's request counter.
                    with patch.object(http_request, '_send_with_retry', lambda send: send()):
                        response = main.dashscope.Generation.call(prompt=prompt, **params)
                    attempt['status_code'] = response.status_code
                    attempt['request_id'] = getattr(response, 'request_id', None)
                    usage = getattr(response, 'usage', None) or {}
                    for key in ('input_tokens', 'output_tokens'):
                        attempt[key] = usage.get(key)
                    if response.status_code != 200:
                        attempt['provider_error'] = 'provider_http_' + str(response.status_code)
                        raise RuntimeError(attempt['provider_error'])
                    attempt['response'] = response.output.choices[0].message.content
                    return attempt['response']
                except Exception as error:
                    attempt.setdefault('provider_error', type(error).__name__)
                    raise RuntimeError(attempt['provider_error']) from None
                finally:
                    attempt['latency_ms'] = round((perf_counter() - started) * 1000, 2)
                    save()

            with patch.object(main, 'call_llm', provider):
                try:
                    extract(transcript, protocol)
                except (RuntimeError, ValueError):
                    pass
            record['result'] = replay(transcript, protocol, record['attempts'], reference)
            save()
            print(protocol, sample, len(record['attempts']), record['result']['success'],
                  record['result']['attempt_validation'], flush=True)
            if run_data['calls'] == 1 and record['attempts'][0].get('provider_error'):
                run_data['stopped_at'] = now()
                save()
                return
    run_data['finished_at'] = now()
    save()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--semantic-sprint', action='store_true', help='Only Range on BC-009 / BC-010, maximum four calls')
    parser.add_argument('--confirm-provider', action='store_true', required=True)
    args = parser.parse_args()
    if args.semantic_sprint:
        run(args.destination, ('ids',), [sample for sample in SAMPLES if sample[0] in ('mixed_unit', 'repeated')])
    else:
        run(args.destination)
