"""Offline replay of saved extraction responses, with no provider calls."""
import argparse
import json
import logging
from pathlib import Path
import sys
from time import perf_counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import main
from qa_dataset import SAMPLES
from qa_diagnostics import diagnostics
from qa_metrics import semantic_scores
from qa_unit_candidate import extract_candidate


def extract(transcript, protocol):
    if protocol == 'unit':
        return extract_candidate(transcript, main._call_validated_json)
    return main.extract_qa(transcript, protocol)


def replay(transcript, protocol, attempts, reference=None):
    prompts = []
    categories = []
    checks = []
    terminal = None

    def model(prompt, **_):
        index = len(prompts)
        prompts.append(prompt)
        if index >= len(attempts):
            raise RuntimeError('No captured response for this attempt')
        checks.append(None)
        if attempts[index].get('provider_error'):
            checks[-1] = attempts[index]['provider_error']
            raise RuntimeError('provider_error')
        return attempts[index]['response']

    parse_json = main.extract_json

    def parse(raw):
        try:
            return parse_json(raw)
        except ValueError:
            categories.append('invalid_json')
            checks[-1] = 'invalid_json'
            raise

    validate_json = main._call_validated_json

    def track(prompt, stage, validator):
        def record(value):
            try:
                result = validator(value)
                checks[-1] = 'passed'
                return result
            except ValueError as error:
                categories.append(getattr(error, 'diagnostic', type(error).__name__).split()[0])
                checks[-1] = getattr(error, 'diagnostic', type(error).__name__)
                raise
        return validate_json(prompt, stage, record)

    started = perf_counter()
    with patch.object(main, 'call_llm', side_effect=model), patch.object(main, '_call_validated_json', track), patch.object(main, 'extract_json', parse):
        try:
            result = extract(transcript, protocol)
        except (ValueError, RuntimeError) as error:
            result = None
            cause = error.__cause__ or error
            terminal = getattr(cause, 'diagnostic', type(cause).__name__).split()[0]

    total = sum(not char.isspace() for char in transcript)
    turns = [turn for pair in (result or {}).get('qa_pairs', []) for turn in pair['turns']]
    covered = sum(sum(not char.isspace() for char in turn['quote']) for turn in turns)
    used = attempts[:len(prompts)]
    groups = [[{'start': turn['start'], 'end': turn['start'] + len(turn['quote']), 'role': turn['role']}
               for turn in pair['turns']] for pair in (result or {}).get('qa_pairs', [])]
    return {
        'protocol': protocol,
        'success': result is not None,
        'first_attempt_success': bool(checks and checks[0] == 'passed'),
        'attempt_validation': checks,
        'terminal_error_category': terminal,
        'validation_error_categories': categories,
        'qa_coverage': covered / total if total else None,
        'groups': groups,
        'eligible_candidate_spans': [span for pair, group in zip((result or {}).get('qa_pairs', []), groups)
                                     if pair.get('role_status') == 'inferred'
                                     for span in group if span['role'] == 'candidate'],
        'semantic': semantic_scores(transcript, groups, reference) if result is not None and reference is not None else None,
        'attempts': len(used),
        'retries': max(0, len(used) - 1),
        'replay_ms': round((perf_counter() - started) * 1000, 2),
        'captured_provider_metrics': [{key: attempt.get(key) for key in
                                      ('input_tokens', 'output_tokens', 'latency_ms')} for attempt in used],
    }


def capture(transcript, protocol, model):
    """Explicit live experiment. Return captured responses in memory only."""
    attempts = []

    def provider(prompt, **_):
        started = perf_counter()
        response = main.dashscope.Generation.call(model=model, prompt=prompt, result_format='message',
                                                  response_format={'type': 'json_object'})
        if response.status_code != 200:
            raise RuntimeError('Provider returned a non-success status')
        text = response.output.choices[0].message.content
        usage = getattr(response, 'usage', {}) or {}
        attempts.append({'response': text, 'input_tokens': usage.get('input_tokens'),
                         'output_tokens': usage.get('output_tokens'), 'latency_ms': (perf_counter() - started) * 1000})
        return text

    with patch.object(main, 'call_llm', provider):
        try:
            extract(transcript, protocol)
        except ValueError:
            pass  # Captured invalid attempts are replayed using the same validation.
    return attempts


def aggregate(rows):
    attempts = sum(row['attempts'] for row in rows)
    return {
        'extraction_success_rate': sum(row['success'] for row in rows) / len(rows),
        'structured_output_validation_failure_rate': sum(len(row['validation_error_categories']) for row in rows) / attempts if attempts else None,
        'retry_rate': sum(row['retries'] > 0 for row in rows) / len(rows),
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('transcript', type=Path, nargs='?')
    for protocol in ('legacy', 'ids', 'unit'):
        parser.add_argument('--' + protocol, type=Path)
    parser.add_argument('--reference', type=Path, help='JSON reference spans for a user-supplied transcript')
    parser.add_argument('--diagnose', action='store_true', help='Inspect saved range responses')
    parser.add_argument('--focus-unit', type=int)
    parser.add_argument('--show-text', action='store_true', help='Print original nearby text to the local terminal')
    parser.add_argument('--live', action='store_true')
    parser.add_argument('--confirm-provider', action='store_true')
    parser.add_argument('--model', default='qwen-plus')
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    files = {name: getattr(args, name) for name in ('legacy', 'ids', 'unit') if getattr(args, name)}
    if args.show_text and not args.diagnose:
        parser.error('--show-text requires --diagnose')
    if args.live:
        if not args.confirm_provider or files or args.diagnose:
            parser.error('--live requires --confirm-provider and cannot be combined with replay or diagnosis')
    elif not args.transcript or not files or (args.diagnose and 'ids' not in files):
        parser.error('Replay requires a transcript and captured output files; diagnosis also requires --ids')
    reference = json.loads(args.reference.read_text()) if args.reference else None
    if args.reference and not args.transcript:
        parser.error('--reference requires a transcript')
    cases = [('user_supplied', args.transcript.read_bytes().decode('utf-8'), reference)] if args.transcript else SAMPLES
    if args.diagnose:
        output = []
        for attempt in json.loads(files['ids'].read_text()):
            try:
                value = main.extract_json(attempt['response'])
            except ValueError:
                output.append({'error': 'invalid_json'})
                continue
            output.append(diagnostics(cases[0][1], value, args.focus_unit, show_text=args.show_text))
    else:
        protocols = ('legacy', 'ids', 'unit') if args.live else files
        output = {}
        for protocol in protocols:
            rows = []
            for name, transcript, reference in cases:
                attempts = capture(transcript, protocol, args.model) if args.live else json.loads(files[protocol].read_text())
                rows.append({'sample': name, 'dataset': 'user_supplied' if args.transcript else 'synthetic',
                             **replay(transcript, protocol, attempts, reference)})
            output[protocol] = {'aggregate': aggregate(rows), 'samples': rows}
    print(json.dumps(output, ensure_ascii=False, indent=2))
