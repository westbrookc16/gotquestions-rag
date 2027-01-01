import json
import unittest
from types import SimpleNamespace

from agent_search import Evidence, Passage


class ClaimValidationTest(unittest.IsolatedAsyncioTestCase):
    async def test_changed_claim_with_same_citation_is_checked_again(self):
        inputs = []

        class Judge:
            async def run(self, payload, **kwargs):
                draft = json.loads(payload)
                inputs.append(draft)
                supported = draft["paragraph"] == "Grace is a gift. [1]"
                return SimpleNamespace(output=SimpleNamespace(directly_supported=supported))

        evidence = Evidence(relevance_agent=Judge())
        evidence.passages[1] = Passage(
            url="https://www.gotquestions.org/grace.html",
            question="What is grace?", passage=1, text="Grace is a gift.",
        )
        prompt = '{"question":"What is grace?"}'
        correct = "Grace is a gift. [1]"
        changed = "Grace is earned by effort. [1]"

        self.assertTrue(await evidence.paragraphs_relevant(prompt, [correct]))
        self.assertFalse(await evidence.paragraphs_relevant(prompt, [changed]))
        self.assertTrue(await evidence.paragraphs_relevant(prompt, [correct]))
        self.assertEqual([draft["paragraph"] for draft in inputs], [correct, changed])
        self.assertEqual(inputs[0]["passages"][0]["citation"], 1)
