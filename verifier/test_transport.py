"""Offline checks for the two independent authentications used by the queue."""
import io
import json
import os
import unittest
from unittest.mock import MagicMock, patch
import worker


class PrivateTransport(unittest.TestCase):
    @patch.dict(os.environ, clear=True)
    def test_site_secret_scoped_to_registry_and_absent_from_oidc(self):
        registry = "https://registry.example"
        os.environ.update({"LEMMAFIELD_ORIGIN": registry,
                           "LEMMAFIELD_SITE_ACCESS": json.dumps({"origin": registry, "token": "fixture-site"}),
                           "ACTIONS_ID_TOKEN_REQUEST_URL": "https://runner.actions.githubusercontent.com/oidc",
                           "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fixture-oidc-request"})
        received = []

        def handle(request, timeout):
            received.append((request.full_url, dict((k.lower(), v) for k, v in request.header_items())))
            return io.BytesIO(b'{"value":"fixture.jwt.payload"}' if len(received) == 1 else b'{"jobs":[]}')

        opener = MagicMock()
        opener.open.side_effect = handle
        with patch("worker.build_opener", return_value=opener):
            self.assertEqual(worker.publish_request("jobs?role=verifier", {}), {"jobs": []})
        self.assertNotIn("oai-sites-authorization", received[0][1])
        self.assertEqual(received[0][1]["authorization"], "Bearer fixture-oidc-request")
        self.assertTrue(received[1][0].startswith(registry + "/api/"))
        self.assertEqual(received[1][1]["oai-sites-authorization"], "Bearer fixture-site")
        self.assertEqual(received[1][1]["authorization"], "Bearer fixture.jwt.payload")
        self.assertIsNone(worker.NoRedirect().redirect_request())

    @patch.dict(os.environ, {"LEMMAFIELD_ORIGIN": "https://registry.example",
                             "LEMMAFIELD_SITE_ACCESS": '{"origin":"https://elsewhere.example","token":"fixture"}'},
                clear=True)
    def test_mismatch_fails_before_sending(self):
        with patch("worker.build_opener") as opener, self.assertRaises(ValueError):
            worker.publish_request("jobs?role=verifier", {})
        opener.assert_not_called()
        with patch("worker.build_opener") as opener, self.assertRaises(ValueError):
            worker.request_json("https://registry.example.other/route", "unused", {}, "fixture")
        opener.assert_not_called()


if __name__ == "__main__":
    unittest.main()
