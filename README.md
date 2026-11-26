# AI Interview Coach

**Turn a real interview recording into a review you can act on.**

AI Interview Coach is a post-interview reflection assistant for job seekers, especially professionals with work experience. Upload a recording, revisit your answers through structured feedback, and ask an AI Coach follow-up questions grounded in the current interview.

This is a local-development V0, not a mock interview platform or a systematic interview training product.

## Project Overview

After an interview, details fade and reviewing a recording takes time. The project addresses four practical problems:

- **Information loss:** preserve a transcript and organized interview questions and answers.
- **High review cost:** turn a recording into a readable review instead of requiring another full listening session.
- **Limited actionable feedback:** connect feedback and next steps to the candidate's actual answers.
- **Knowledge gaps:** let the user ask for explanations and clarification while the interview context is still available.

Longitudinal learning and cross-interview assessment are outside V0.

## Key Features

- **Audio Upload & Transcription:** upload recordings, decode and resample supported media, split audio into bounded segments, and transcribe through DashScope ASR. The backend upload limit is 100 MB; decoding depends on PyAV's supported formats.
- **Structured Interview Review:** an overall assessment and concise summary, followed by organized Q&A.
- **Question-level Feedback:** original answers, overall feedback, next steps, reference examples when available, and secondary assessments for Relevance, Structure, Specificity, Depth, and Communication.
- **AI Coach Follow-up:** streamed conversation about the whole interview or a selected question, with recent conversation history and locally saved messages.
- **Automatic Role-based Organization:** history groups interviews by Target Role, trimming surrounding whitespace and matching case-insensitively. Each interview retains its own company, JD, and round. Missing-role legacy records appear under Uncategorized.
- **Local Interview History:** transcripts, reports, metadata, and Coach messages persist in IndexedDB and can be reopened after refresh.

An optional JD-driven capability analysis pipeline also exists in the backend. It validates requirement references and answer quotations, computes capability statuses, and isolates failures from the general report. It is separate from the five question-level review dimensions; the current Review UI does not render the full V1.2 capability structure.

## User Workflow

**Upload → Transcription → Analysis → Review → Coach → History**

1. Select a recording and provide a required Target Role and interview round; company and JD are optional.
2. The backend transcribes the recording. A successful transcript is saved locally before analysis begins.
3. The application extracts Q&A and generates overall and question-level feedback.
4. Open question cards to review your answer, feedback, next steps, and dimensions.
5. Ask the Coach about a specific answer or the broader interview.
6. Reopen the interview from the Sidebar, filtered automatically by role.

Analysis can be retried from a saved transcript. Upload or transcription failures require submitting the recording again.

## Technical Architecture

| Layer | Implementation |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router, CSS, React Markdown + remark-gfm |
| Backend | Python, FastAPI, Uvicorn, PyAV audio conversion |
| Transcription | DashScope `qwen3-asr-flash` |
| Analysis and Coach | DashScope `qwen-plus`; Coach responses use server-sent events |
| Persistence | Browser IndexedDB via `idb`; no backend application database |
| Tests | Node test runner, fake-indexeddb, Python unittest and SDK mocks |

```mermaid
flowchart LR
    Browser[React application] -->|Recording| API[FastAPI]
    API --> Audio[PyAV conversion and segmentation]
    Audio --> ASR[DashScope ASR]
    ASR -->|Transcript| API
    Browser -->|Transcript and optional JD| API
    API --> Review[Q&A extraction and general review]
    Review --> LLM[DashScope qwen-plus]
    API --> Capability[Optional JD capability validation]
    Capability --> LLM
    Browser -->|Current interview and recent chat| Coach[FastAPI Coach SSE]
    Coach --> LLM
    Browser <-->|Records and messages| IDB[Browser IndexedDB]
```

The browser orchestrates upload and analysis as separate requests. General analysis extracts Q&A before generating feedback. Optional capability analysis uses server-generated Q&A IDs and strict source checks; its failure does not discard the general review.

Coach context is scoped to the current interview. Whole-interview requests include the transcript and question-level feedback; focused requests include the selected Q&A and feedback. Recent chat history is bounded. JD and V1.2 capability results are not currently included in the Coach context.

### API

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/` | Basic backend response |
| POST | `/api/interviews/upload` | Multipart file upload; returns filename and transcript |
| POST | `/api/interviews/analyze` | Transcript analysis with optional JD, role, and round |
| POST | `/api/interviews/coach` | Contextual Coach reply streamed as SSE |

### Local data

IndexedDB database `ai-interview-coach`, version **2**, contains:

- `interviews`: keyed by `id`; stores role, company, round, optional JD, transcript, analysis, status, and timestamps. A legacy-compatible `folderId` index remains.
- `coachMessages`: keyed by `id`, indexed by `interviewId`.
- `folders`: retained for compatibility with the earlier data-layer implementation; current UI grouping is derived from role and does not require manual folders.

The v1 upgrade adds structures without rewriting existing interviews or messages. Legacy sessionStorage migration is also supported. Role groups are derived on read, not written as a second classification system.

## Getting Started

### Prerequisites

- Node.js **22.12+** for Vite 8, with npm. The test commands below use Node's TypeScript stripping support.
- Python **3.10+** and a virtual environment.
- A DashScope account and API key with access to the configured models.

### Backend

From the repository root:

```bash
python3 -m venv backend/venv
backend/venv/bin/python -m pip install -r backend/requirements.txt
```

Set `DASHSCOPE_API_KEY` in the backend environment. Alternatively, create a local `backend/.env` containing:

```dotenv
DASHSCOPE_API_KEY=your_dashscope_api_key
```

The backend uses `python-dotenv`. Keep the real value private and never commit it. The frontend does not require a model API key.

Start the backend from its directory:

```bash
cd backend
source venv/bin/activate
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

On Windows, use the equivalent virtual-environment activation and executable paths.

### Frontend

In another terminal, from the repository root:

```bash
npm ci
npm run dev
```

Open the URL printed by Vite. The frontend currently calls `http://127.0.0.1:8000` directly.

CORS allows HTTP origins on `localhost` and `127.0.0.1`, ports **5173–5199**. Vite may choose another port if the default is occupied; stay within that range. Production hosting requires an explicit API/CORS configuration review.

**Use the same frontend origin consistently:** changing the hostname or port opens a different browser storage origin, so existing interview history will not appear there.

## Testing

### Frontend

```bash
node --experimental-strip-types --test frontend-tests/*.test.mjs
npm run build
```

Tests cover storage and migration, role grouping, rendered history markup, request handling, and review formatting. Component rendering tests do not replace real browser interaction tests.

`npm run lint` and `npm run preview` are also available. This README does not claim a current lint or test pass count.

### Backend mock suites

Run from the repository root after installing backend dependencies:

```bash
backend/venv/bin/python -m unittest discover -s backend -p 'test_capability*.py'
backend/venv/bin/python -m unittest discover -s backend -p 'test_source_diagnostics.py'
backend/venv/bin/python -m unittest discover -s backend -p 'test_performance_optimizations.py'
backend/venv/bin/python -m unittest discover -s backend -p 'test_upload_transcription.py'
backend/venv/bin/python -m unittest discover -s backend -p 'test_cors.py'
git diff --check
```

These suites mock model/ASR calls where exercised. Avoid broad `test_*.py` discovery for offline testing: some older exploratory scripts, including Q&A and speaker-role scripts, invoke real services.

### Core Demo checklist

With both servers running and a valid key, manually verify:

1. Upload a recording you are authorized to process, with a valid Target Role and round.
2. Confirm transcript persistence, overall summary, expandable question feedback, and dimensions.
3. Ask a focused Coach question and a whole-interview follow-up; verify streaming and history restoration.
4. Open history from the Sidebar; confirm role counts, filtering, and time-descending records.
5. Refresh the review and history pages; confirm the report, grouping, and Coach conversation remain available.

This checklist calls real services and may incur provider charges. Automated mock tests do not measure real model quality.

## Current Scope & Limitations

- **Local persistence, not cloud sync:** records belong to the current browser origin. Clearing site data can remove them. There is no account system, cloud backup, or cross-device synchronization.
- **External AI processing:** recordings are processed by the backend and ASR provider; interview text is sent to the model provider. Local history storage does not mean all processing stays on-device.
- **No recording library:** the backend uses temporary processing files; the browser does not persist a replayable audio archive.
- **Model uncertainty:** transcription, speaker-role inference, Q&A pairing, and feedback can be wrong. Source matching checks textual consistency, not the truth of a candidate's experience or verified speaker identity.
- **Strict optional capability validation:** unsupported references or malformed outputs can fail capability analysis while the general review remains usable. A bounded repair retry is not a guarantee of success.
- **Bounded Coach context:** recent messages are limited, and long input has request limits. No cross-interview context is injected.
- **No outcome claims:** generated advice and reference examples are suggestions, not evidence of improved hiring outcomes or verified past achievements.
- **Development deployment:** API URLs are local, and the app is not presented as a hardened public multi-user service. Some UI copy and feedback are bilingual.

V0 does not include mock interviews, scheduled practice, longitudinal scoring, or automatic analysis across interviews.

## Product Decisions

**Why real interview review?** The product starts with an interaction that already happened: a specific question, a real answer, and concrete uncertainty. This keeps feedback grounded and reduces the work required to reconstruct the interview.

**Why automatic Target Role grouping?** Users already provide the role during upload. Reusing it avoids folder maintenance while allowing different companies, JDs, and rounds within one direction. Normalization is deterministic; AI does not guess which roles are equivalent.

**Why defer long-term tracking?** Reliable longitudinal assessment requires consistent evidence and interpretation across interviews. V0 focuses on making one interview useful before adding comparisons or progress claims.

**Why keep an AI Coach?** A static report cannot anticipate every knowledge gap. Contextual follow-up lets users clarify feedback and ask about concepts without reconstructing the interview in a separate chat.
