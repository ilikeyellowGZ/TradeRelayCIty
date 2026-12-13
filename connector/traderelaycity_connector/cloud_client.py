"""Outbound HTTPS client for owner-paired snapshots and demo opinions."""
from __future__ import annotations

import json
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class CloudClientError(RuntimeError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise CloudClientError("Connector API redirects are not accepted")


def validate_website_url(url: str) -> str:
    parsed = urlsplit(url)
    local_http = parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if (parsed.scheme != "https" and not local_http) or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise ValueError("TradeRelayCity website must be an HTTPS origin (loopback HTTP allowed for local testing) without a path or credentials")
    return url.rstrip("/")


class CloudClient:
    def __init__(self, website_url: str, timeout: float = 10):
        self.website_url = validate_website_url(website_url)
        self.timeout = min(max(float(timeout), 1), 30)
        self._opener = build_opener(_NoRedirect)

    def _post(self, path: str, body: dict, token: str | None = None) -> dict:
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        if len(data) > 32_768:
            raise CloudClientError("Connector request exceeds size limit")
        headers = {"content-type": "application/json", "accept": "application/json", "user-agent": "TradeRelayCity-Connector/0.1"}
        if token:
            headers["authorization"] = f"Bearer {token}"
        request = Request(self.website_url + path, data=data, headers=headers, method="POST")
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(16_385)
        except HTTPError as error:
            raise CloudClientError(f"Connector API rejected request (HTTP {error.code})") from None
        except (URLError, TimeoutError) as error:
            raise CloudClientError("Connector API is unreachable; retry later") from error
        if len(raw) > 16_384:
            raise CloudClientError("Connector API response exceeds size limit")
        try:
            result = json.loads(raw)
        except json.JSONDecodeError as error:
            raise CloudClientError("Connector API returned invalid JSON") from error
        if not isinstance(result, dict):
            raise CloudClientError("Connector API returned an invalid response")
        return result

    def active_demo_strategy(self, token: str, account_id: str) -> dict | None:
        if not token or len(token) != 43 or not account_id or len(account_id) > 100:
            raise CloudClientError("Paired DEMO account credential is missing")
        request = Request(self.website_url + "/api/connector/demo/strategy?accountId=" + quote(account_id, safe="") + "&budget=1",
                          headers={"authorization": f"Bearer {token}", "accept": "application/json", "user-agent": "TradeRelayCity-Connector/0.1"}, method="GET")
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(16_385)
        except HTTPError as error:
            raise CloudClientError(f"Strategy request rejected (HTTP {error.code})") from None
        except (URLError, TimeoutError) as error:
            raise CloudClientError("Strategy service is unreachable; retry later") from error
        if len(raw) > 16_384:
            raise CloudClientError("Strategy response exceeds size limit")
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as error:
            raise CloudClientError("Strategy service returned invalid JSON") from error
        if not isinstance(data, dict) or "strategy" not in data or (data["strategy"] is not None and (not isinstance(data["strategy"], dict) or not isinstance(data["strategy"].get("id"), str) or not isinstance(data["strategy"].get("config"), dict))):
            raise CloudClientError("Strategy service returned an invalid strategy")
        return data["strategy"]

    def live_controls(self, token: str, account_id: str) -> dict:
        """Read the effective policy for this device's exact paired LIVE account."""
        if not token or len(token) != 43 or not account_id or len(account_id) > 100:
            raise CloudClientError("Paired LIVE account credential is missing")
        request = Request(self.website_url + "/api/connector/live/controls?accountId=" + quote(account_id, safe=""),
                          headers={"authorization": f"Bearer {token}", "accept": "application/json", "user-agent": "TradeRelayCity-Connector/0.1"}, method="GET")
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(16_385)
        except HTTPError as error:
            raise CloudClientError(f"LIVE policy request rejected (HTTP {error.code})") from None
        except (URLError, TimeoutError) as error:
            raise CloudClientError("LIVE policy service is unreachable; entry remains blocked") from error
        if len(raw) > 16_384:
            raise CloudClientError("LIVE policy response exceeds size limit")
        try:
            result = json.loads(raw)
        except json.JSONDecodeError as error:
            raise CloudClientError("LIVE policy service returned invalid JSON") from error
        controls = result.get("controls") if isinstance(result, dict) else None
        readiness = result.get("readiness") if isinstance(result, dict) else None
        if (not isinstance(result, dict) or result.get("accountId") != account_id
                or not isinstance(controls, dict) or not isinstance(readiness, dict)
                or not isinstance(readiness.get("entryEnabled"), bool)
                or not isinstance(controls.get("maxRiskBps"), int) or isinstance(controls.get("maxRiskBps"), bool)
                or not 1 <= controls["maxRiskBps"] <= 50
                or not isinstance(controls.get("maxRiskAmountCents"), int) or isinstance(controls.get("maxRiskAmountCents"), bool)
                or not 1 <= controls["maxRiskAmountCents"] <= 100_000_000):
            raise CloudClientError("LIVE policy response is invalid or lacks a risk amount")
        return result

    def pair(self, code: str, name: str) -> str:
        result = self._post("/api/connector/pair", {"code": code, "name": name})
        token, device_id = result.get("token"), result.get("deviceId")
        if not isinstance(token, str) or len(token) != 43 or not isinstance(device_id, str) or not device_id:
            raise CloudClientError("Pairing response did not include a device credential")
        return token

    def upload_snapshot(self, token: str, snapshot: dict) -> dict:
        if not token or len(token) != 43:
            raise CloudClientError("Paired device credential is missing")
        result = self._post("/api/connector/snapshot", snapshot, token)
        account = snapshot.get("account")
        if (result.get("mode") != "BROKER_READ_ONLY" or not isinstance(result.get("accountId"), str) or not result["accountId"]
                or not isinstance(account, dict) or result.get("environment") != account.get("environment")
                or result.get("observedAt") != snapshot.get("observedAt")):
            raise CloudClientError("Connector API did not confirm the exact account mode and read-only snapshot")
        return result

    def report_status(self, token: str, state: str) -> None:
        if not token or len(token) != 43 or state not in ("MCP_OFFLINE", "MCP_ERROR", "PAUSED"):
            raise CloudClientError("Invalid connector status report")
        result = self._post("/api/connector/status", {"state": state}, token)
        if result.get("state") != state:
            raise CloudClientError("Connector API did not confirm this status")

    def sign_out(self, token: str) -> None:
        if not token or len(token) != 43:
            raise CloudClientError("Paired device credential is missing")
        try:
            result = self._post("/api/connector/sign-out", {}, token)
        except CloudClientError as error:
            if str(error) == "Connector API rejected request (HTTP 401)":
                return  # The website has already revoked this device.
            raise
        if result.get("signedOut") is not True:
            raise CloudClientError("Connector API did not confirm sign-out")

    def request_demo_opinion(self, token: str, request: dict) -> dict:
        if not token or len(token) != 43:
            raise CloudClientError("Paired device credential is missing")
        result = self._post("/api/connector/demo/opinion", request, token)
        if result.get("decision") not in ("HOLD", "BUY", "SELL") or not isinstance(result.get("approved"), bool) or not isinstance(result.get("decisionId"), str) or not isinstance(result.get("expiresAt"), str):
            raise CloudClientError("Connector API returned an invalid demo opinion")
        return result
