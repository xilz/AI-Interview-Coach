"""Validate the journey-scoped wire contract independently of browser storage."""
import json
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

CONTEXT_BYTES = 24_000
NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class StrictPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class JourneyIdentity(StrictPayload):
    id: NonBlank
    name: NonBlank
    role: NonBlank
    company: str
    defaultJd: str


class JourneyQuestion(StrictPayload):
    question: NonBlank
    answer: NonBlank
    feedback: str
    answer_source: Literal['semantic_v2'] | None = None


class JourneyInterview(StrictPayload):
    id: NonBlank
    round: str
    date: NonBlank
    role: str
    jd: str
    review: str
    qa: list[JourneyQuestion] = Field(min_length=1)


class JourneyContext(StrictPayload):
    journey: JourneyIdentity
    eligibleCount: int
    omitted: bool
    interviews: list[JourneyInterview] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_scope(self):
        ids = {item.id for item in self.interviews}
        count = len(self.interviews)
        if len(ids) != count or self.eligibleCount < count:
            raise ValueError("Invalid interview scope")
        if self.eligibleCount != count and not self.omitted:
            raise ValueError("Incomplete context must be disclosed")
        return self


class JourneyTurn(StrictPayload):
    role: Literal["user", "assistant"]
    content: NonBlank


class JourneyCoachRequest(StrictPayload):
    question: NonBlank = Field(max_length=4000)
    context: JourneyContext
    history: list[JourneyTurn] = Field(default_factory=list, max_length=12)


def context_json(context):
    return json.dumps(context, ensure_ascii=False, separators=(",", ":"))
