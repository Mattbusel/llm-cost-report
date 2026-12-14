# Example call site used by this repository's own pull request check.
from openai import OpenAI

client = OpenAI()

SYSTEM_PROMPT = "Summarize the support ticket in three bullet points for the on-call engineer."


def summarize(ticket: str) -> str:
    r = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": ticket}],
    )
    return r.choices[0].message.content
