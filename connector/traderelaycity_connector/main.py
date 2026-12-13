from __future__ import annotations

import asyncio
import json
import os
import sys
import tkinter as tk
import queue
import threading
import time
import webbrowser
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from .mcp_adapter import inspect_mt5
from .broker_snapshot import read_broker_snapshot
from .cloud_client import CloudClient, validate_website_url
from .connector_flow import DEVICE_CREDENTIAL, pair_device, sign_out_device, sync_read_only
from .demo_bot import bot_error_detail, run_demo_cycle
from .journal import Journal
from .instance_lock import InstanceAlreadyRunning, SingleInstanceLock
from .secure_store import CredentialStoreError, delete_secret, read_secret, store_secret
from .release_site import release_website_url

APP_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "TradeRelayCity"
CONFIG_FILE = APP_DIR / "config.json"
MCP_CREDENTIAL = "TradeRelayCity/mt5-mcp"


def icon_path() -> Path:
    bundle_root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
    return bundle_root / "assets" / "TradeRelayCity.ico"

def load_config() -> dict:
    defaults = {"website_url": release_website_url(), "mcp_url": "http://127.0.0.1:22346/mcp", "environment": "SIMULATED", "live_entry_enabled": False}
    if CONFIG_FILE.exists():
        try:
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            return {**defaults, **data} if isinstance(data, dict) else defaults
        except (OSError, json.JSONDecodeError):
            return defaults
    return defaults


def trading_page_url(website_url: str) -> str:
    return validate_website_url(website_url) + "/app/trading"


def mt5_executable(path: str) -> Path:
    executable = Path(path)
    if executable.name.lower() not in {"terminal64.exe", "terminal.exe"} or not executable.is_file():
        raise ValueError("Select your MT5 terminal64.exe or terminal.exe file")
    return executable


def open_website_and_mt5(website_url: str, mt5_path: str, launch_mt5, open_website) -> None:
    url = trading_page_url(website_url)
    executable = mt5_executable(mt5_path)
    launch_mt5(str(executable))
    if not open_website(url):
        raise RuntimeError("MT5 opened, but the website browser did not open")


def account_connection_message(account: dict) -> tuple[str, str]:
    environment = account["environment"]
    status = f"{environment} account connected · read only"
    identity = f"{account['name']} · {account['broker']} / {account['server']} / {account['login']} ({account['currency']})" if account.get("name") else f"{account['broker']} / {account['server']} / {account['login']} ({account['currency']})"
    purpose = "DEMO bot requires separate session arming." if environment == "DEMO" else "LIVE automatic trading is disabled in this build."
    return status, f"MT5 key authenticated for {identity}. {purpose}"


def account_binding(account: dict) -> str:
    return "|".join((account["broker"], account["server"], account["login"]))

class ConnectorApp(tk.Tk):
    def __init__(self):
        super().__init__()
        icon = icon_path()
        if icon.is_file():
            self.iconbitmap(default=str(icon))
        self.title("TradeRelayCity Connector")
        self.geometry(f"620x{min(960, self.winfo_screenheight() - 110)}")
        self.minsize(580, 500)
        self.configure(bg="#f7f5f0")
        self.config_data = load_config()
        self.status = tk.StringVar(value="Offline · no account bound")
        self.message = tk.StringVar(value="Pair this device from the signed-in website, then sync a read-only MT5 snapshot.")
        self.sync_enabled = bool(self.config_data.get("auto_sync_enabled", False))
        self.sync_busy = False
        self.sync_results: queue.Queue[tuple[bool, str, str, str, str]] = queue.Queue()
        self.test_busy = False
        self.test_results: queue.Queue[tuple[bool, str, str, str, str]] = queue.Queue()
        self.demo_results: queue.Queue[tuple[bool, str]] = queue.Queue()
        self.demo_busy = False
        self.close_pending = False
        self.sign_out_busy = False
        self.sign_out_results: queue.Queue[tuple[bool, str]] = queue.Queue()
        self.demo_arm = tk.BooleanVar(value=False)
        self.demo_watch = tk.BooleanVar(value=False)
        self.demo_state = tk.StringVar(value="MT5 DEMO bot: account check required · LIVE entries disabled")
        self.last_demo_result = tk.StringVar(value="No DEMO check yet this session.")
        self.connected_environment: str | None = None
        self.connected_binding: str | None = None
        self.demo_arm.trace_add("write", lambda *_: self._refresh_demo_state())
        self.demo_watch.trace_add("write", lambda *_: self._refresh_demo_state())
        self.next_demo_at = 0.0
        self._build()
        self.protocol("WM_DELETE_WINDOW", self._on_close)
        self.after(200, self._drain_sync_results)
        self.after(15_000, self._scheduled_sync)

    def _build(self) -> None:
        style = ttk.Style(self)
        style.theme_use("clam")
        style.configure("TFrame", background="#f7f5f0")
        style.configure("TLabel", background="#f7f5f0", foreground="#041e42", font=("Segoe UI", 10))
        style.configure("Title.TLabel", font=("Segoe UI", 18, "bold"))
        style.configure("Hint.TLabel", foreground="#526174", wraplength=535)
        self.viewport = tk.Canvas(self, highlightthickness=0, bg="#f7f5f0")
        scroll = ttk.Scrollbar(self, orient="vertical", command=self.viewport.yview)
        scroll.pack(side="right", fill="y")
        self.viewport.configure(yscrollcommand=scroll.set)
        self.viewport.pack(fill="both", expand=True)
        outer = ttk.Frame(self.viewport, padding=24)
        window = self.viewport.create_window(0, 0, window=outer, anchor="nw")
        self.viewport.bind("<Configure>", lambda event: self.viewport.itemconfigure(window, width=event.width))
        outer.bind("<Configure>", lambda _: self.viewport.configure(scrollregion=self.viewport.bbox("all")))
        self.bind("<MouseWheel>", lambda event: self.viewport.yview_scroll(-int(event.delta / 120), "units"))
        ttk.Label(outer, text="TRADERELAYCITY CONNECTOR", style="Title.TLabel").pack(anchor="w")
        ttk.Label(outer, textvariable=self.status, foreground="#1553d5").pack(anchor="w", pady=(7, 18))
        fields = [
            ("TradeRelayCity website URL", "website_url", release_website_url(), "Enter the website address you use to sign in."),
            ("MT5 MCP endpoint (local PC only)", "mcp_url", "http://127.0.0.1:22346/mcp", "Enter the local MT5 connection address on this computer."),
        ]
        self.entries: dict[str, ttk.Entry] = {}
        for label, key, default, hint in fields:
            ttk.Label(outer, text=label).pack(anchor="w", pady=(7, 3))
            ttk.Label(outer, text=f"[{hint}]", style="Hint.TLabel").pack(anchor="w")
            entry = ttk.Entry(outer)
            entry.insert(0, self.config_data.get(key, default))
            entry.pack(fill="x", ipady=5)
            self.entries[key] = entry
        ttk.Label(outer, text="MT5 MCP Bearer key (kept in Windows Credential Manager)").pack(anchor="w", pady=(12, 3))
        ttk.Label(outer, text="[Enter the secret key from your local MT5 MCP service.]", style="Hint.TLabel").pack(anchor="w")
        self.secret = ttk.Entry(outer, show="•")
        self.secret.pack(fill="x", ipady=5)
        try:
            self.secret.insert(0, read_secret(MCP_CREDENTIAL) or "")
        except CredentialStoreError:
            pass
        ttk.Label(outer, textvariable=self.demo_state, foreground="#8e2535").pack(anchor="w", pady=(16, 5))
        row = ttk.Frame(outer)
        row.pack(fill="x", pady=(9, 11))
        ttk.Button(row, text="Save local settings", command=self.save).pack(side="left")
        self.test_button = ttk.Button(row, text="Test connection (read only)", command=self.test_connection)
        self.test_button.pack(side="right")
        ttk.Label(outer, text="One-time pairing code from the website").pack(anchor="w", pady=(8, 3))
        ttk.Label(outer, text="[Paste the code shown on the website to link this device.]", style="Hint.TLabel").pack(anchor="w")
        self.pair_code = ttk.Entry(outer)
        self.pair_code.pack(fill="x", ipady=5)
        cloud_row = ttk.Frame(outer)
        cloud_row.pack(fill="x", pady=(10, 12))
        ttk.Button(cloud_row, text="Pair this device", command=self.pair).pack(side="left")
        ttk.Button(cloud_row, text="Sync MT5 snapshot (read only)", command=self.sync_snapshot).pack(side="right")
        launch_row = ttk.Frame(outer)
        launch_row.pack(fill="x", pady=(0, 8))
        ttk.Button(launch_row, text="Open Trading page on website", command=self.open_trading_page).pack(side="left")
        ttk.Button(launch_row, text="Open website and MT5", command=self.open_both_apps).pack(side="right")
        self.auto_sync_button = ttk.Button(outer, text="Pause automatic sync" if self.sync_enabled else "Resume automatic sync", command=self.toggle_auto_sync)
        self.auto_sync_button.pack(anchor="w", pady=(0, 10))
        self.sign_out_button = ttk.Button(outer, text="Sign out and disconnect", command=self.sign_out)
        self.sign_out_button.pack(anchor="w", pady=(0, 10))
        ttk.Separator(outer).pack(fill="x", pady=3)
        self.demo_arm_control = ttk.Checkbutton(outer, text="Arm EURUSD DEMO orders for this session", variable=self.demo_arm, state="disabled")
        self.demo_arm_control.pack(anchor="w", pady=(5, 3))
        ttk.Label(outer, text="[Allow practice orders up to this account's daily DEMO entry limit on the website's Trading page.]", style="Hint.TLabel").pack(anchor="w")
        self.demo_watch_control = ttk.Checkbutton(outer, text="Run the demo bot every 15 minutes while armed", variable=self.demo_watch, state="disabled")
        self.demo_watch_control.pack(anchor="w", pady=(0, 5))
        ttk.Label(outer, text="Keep MT5 running. You can minimize this window and close the browser.", style="Hint.TLabel").pack(anchor="w")
        self.demo_run_button = ttk.Button(outer, text="Run one demo bot cycle", command=self.run_demo_bot, state="disabled")
        self.demo_run_button.pack(anchor="w", pady=(0, 10))
        ttk.Separator(outer).pack(fill="x", pady=7)
        ttk.Label(outer, textvariable=self.last_demo_result, style="Hint.TLabel").pack(fill="x", anchor="w", pady=(0, 6))
        ttk.Label(outer, textvariable=self.message, style="Hint.TLabel").pack(fill="x", anchor="w")

    def _on_close(self) -> None:
        if self.demo_busy:
            messagebox.showinfo("DEMO check in progress", "Wait for the current check to finish before exiting. You can minimize the connector while it runs.", parent=self)
            return
        if self.demo_arm.get() and self.demo_watch.get():
            self.close_pending = True
            try:
                keep_running = messagebox.askyesnocancel(
                    "Keep the DEMO bot running?",
                    "Yes minimizes the connector and keeps checking for DEMO orders every 15 minutes. Keep MT5 running.\n\n"
                    "No stops checks and exits. Existing MT5 positions stay open.",
                    default=messagebox.CANCEL, parent=self)
            finally:
                self.close_pending = False
            if keep_running is None:
                return
            if keep_running:
                self.iconify()
                return
        self.demo_watch.set(False)
        self.demo_arm.set(False)
        self.destroy()

    def save(self) -> bool:
        APP_DIR.mkdir(parents=True, exist_ok=True)
        self.config_data = {"website_url": self.entries["website_url"].get().strip(), "mcp_url": self.entries["mcp_url"].get().strip(), "mt5_executable": self.config_data.get("mt5_executable", ""), "environment": "SIMULATED", "auto_sync_enabled": self.sync_enabled, "live_entry_enabled": False}
        key = self.secret.get().strip()
        if key:
            try:
                store_secret(MCP_CREDENTIAL, key)
            except CredentialStoreError as error:
                messagebox.showerror("Secure storage unavailable", str(error))
                return False
        CONFIG_FILE.write_text(json.dumps(self.config_data, indent=2), encoding="utf-8")
        self.message.set(f"Settings saved locally. Credentials use Windows Credential Manager. Configuration: {CONFIG_FILE}")
        return True

    def test_connection(self) -> None:
        if self.test_busy or self.sign_out_busy or not self.save():
            return
        key = self.secret.get().strip()
        if not key:
            messagebox.showinfo("MT5 key required", "Copy the MCP Bearer key from the local MT5 terminal configuration.")
            return
        endpoint = self.entries["mcp_url"].get().strip()
        self._set_connected_environment(None)
        self.test_busy = True
        self.test_button.configure(state="disabled")
        self.status.set("Checking MT5 account · read only")
        self.message.set("Authenticating the MT5 key and reading the broker account.")

        def work() -> None:
            try:
                async def check() -> tuple:
                    diagnostics = await inspect_mt5(endpoint, key)
                    snapshot = await read_broker_snapshot(endpoint, key)
                    return diagnostics, snapshot

                diagnostics, snapshot = asyncio.run(check())
                status, detail = account_connection_message(snapshot["account"])
                if snapshot["account"]["name"]:
                    status = f"{snapshot['account']['name']} · {status}"
                tools = ', '.join(diagnostics.allowed_read_only_tools) or 'none'
                self.test_results.put((True, status, f"{detail}\nRead-only tools: {tools}", snapshot["account"]["environment"], account_binding(snapshot["account"])))
            except Exception as error:  # bounded diagnostic; never include the key
                self.test_results.put((False, "Offline · MCP connection check failed", f"{type(error).__name__}: {str(error)[:240]}", "", ""))

        threading.Thread(target=work, daemon=True).start()

    def pair(self) -> None:
        if not self.save():
            return
        code = self.pair_code.get().strip().upper()
        self.status.set("Pairing · exchanging one-time code")
        self.update_idletasks()
        try:
            cloud = CloudClient(self.entries["website_url"].get().strip())
            pair_device(cloud, code, "Windows connector", store_secret)
            self.pair_code.delete(0, tk.END)
            self.status.set("Paired · read-only access")
            self.message.set("Device credential saved in Windows Credential Manager. Sync a snapshot after the MT5 read-only check succeeds.")
        except Exception as error:
            self.status.set("Pairing failed")
            self.message.set(f"{type(error).__name__}: {str(error)[:240]}")

    def open_trading_page(self) -> None:
        try:
            url = trading_page_url(self.entries["website_url"].get().strip())
            if not webbrowser.open_new_tab(url):
                raise RuntimeError("No browser could be opened")
            self.message.set("Trading page opened in your browser. Sign in there if prompted.")
        except (ValueError, RuntimeError) as error:
            self.message.set(f"Could not open Trading page: {error}")

    def open_both_apps(self) -> None:
        website_url = self.entries["website_url"].get().strip()
        try:
            trading_page_url(website_url)
            selected = self.config_data.get("mt5_executable", "")
            try:
                mt5_executable(selected)
            except ValueError:
                selected = filedialog.askopenfilename(
                    parent=self,
                    title="Select your MetaTrader 5 terminal",
                    filetypes=[("MetaTrader 5 terminal", "terminal64.exe terminal.exe"), ("Windows applications", "*.exe")],
                )
                if not selected:
                    self.message.set("Select the MT5 terminal file to open both apps.")
                    return
            executable = mt5_executable(selected)
            self.config_data["mt5_executable"] = str(executable)
            if not self.save():
                return
            open_website_and_mt5(website_url, str(executable), os.startfile, webbrowser.open_new_tab)
            self.message.set("MT5 and the website Trading page opened. Sign in on the website if prompted.")
        except (ValueError, RuntimeError, OSError) as error:
            self.message.set(f"Could not open both apps: {error}")

    def sync_snapshot(self) -> None:
        if self.sync_busy or self.demo_busy or self.test_busy or self.sign_out_busy or not self.save():
            return
        self.sync_busy = True
        website = self.config_data["website_url"]
        endpoint = self.config_data["mcp_url"]
        self.status.set("Syncing MT5 read-only account and positions")

        def work() -> None:
            try:
                mcp_key = read_secret(MCP_CREDENTIAL)
                device_token = read_secret(DEVICE_CREDENTIAL)
                if not mcp_key or not device_token:
                    raise ValueError("MT5 MCP key and paired device credential are both required")
                cloud = CloudClient(website)
                binding = ""
                account_name = ""

                async def read_with_binding(url: str, key: str) -> dict:
                    nonlocal binding, account_name
                    snapshot = await read_broker_snapshot(url, key)
                    binding = account_binding(snapshot["account"])
                    account_name = snapshot["account"]["name"] or ""
                    return snapshot

                result = asyncio.run(sync_read_only(cloud, read_with_binding, endpoint, mcp_key, device_token))
                self.sync_results.put((True, str(result["observedAt"]), str(result["environment"]), binding, account_name))
            except Exception as error:
                self.sync_results.put((False, f"{type(error).__name__}: {str(error)[:200]}", "", "", ""))

        threading.Thread(target=work, daemon=True).start()

    def _refresh_demo_state(self) -> None:
        if self.connected_environment == "DEMO":
            state = "not armed"
            if self.demo_arm.get():
                state = "ARMED · every 15 min" if self.demo_watch.get() else "ARMED · manual checks only"
            self.demo_state.set(f"MT5 DEMO bot: {state} · LIVE entries disabled")
        elif self.connected_environment == "LIVE":
            self.demo_state.set("MT5 DEMO bot: unavailable on LIVE account · LIVE entries disabled")
        else:
            self.demo_state.set("MT5 DEMO bot: account check required · LIVE entries disabled")

    def _set_connected_environment(self, environment: str | None, binding: str | None = None) -> None:
        verified = environment in ("DEMO", "LIVE") and bool(binding)
        if self.connected_binding != binding:
            self.last_demo_result.set("No DEMO check yet for this account.")
        if not verified or environment != "DEMO" or (self.connected_binding and self.connected_binding != binding):
            self.demo_arm.set(False)
            self.demo_watch.set(False)
        self.connected_environment = environment if verified else None
        self.connected_binding = binding if verified else None
        state = "normal" if self.connected_environment == "DEMO" else "disabled"
        for control in (self.demo_arm_control, self.demo_watch_control, self.demo_run_button):
            control.configure(state=state)
        self._refresh_demo_state()

    def _drain_sync_results(self) -> None:
        try:
            success, status, detail, environment, binding = self.test_results.get_nowait()
        except queue.Empty:
            pass
        else:
            self.test_busy = False
            self.test_button.configure(state="normal")
            self._set_connected_environment(environment if success else None, binding if success else None)
            self.status.set(status)
            self.message.set(detail)
        try:
            success, detail, environment, binding, account_name = self.sync_results.get_nowait()
        except queue.Empty:
            pass
        else:
            self.sync_busy = False
            self._set_connected_environment(environment if success else None, binding if success else None)
            self.status.set(f"{account_name} · {environment} account matched to website · read only" if success and account_name else f"{environment} account matched to website · read only" if success else "Snapshot sync failed; retry available")
            self.message.set(f"{account_name or 'MT5 account name unavailable'} · {binding.replace('|', ' / ')}. Exact paired {environment} account matched at {detail}. No order tool was called. {'DEMO bot requires separate arming.' if environment == 'DEMO' else 'LIVE automatic trading is disabled in this build.'}" if success else detail)
        try:
            success, detail = self.demo_results.get_nowait()
        except queue.Empty:
            pass
        else:
            self.demo_busy = False
            self.status.set("Demo bot cycle complete" if success else "Demo bot blocked")
            self.last_demo_result.set(f"{time.strftime('%H:%M:%S')} · {'' if success else 'BLOCKED · '}{detail}")
            self.message.set("Check MT5 Trade and History for broker-confirmed results.")
        try:
            success, detail = self.sign_out_results.get_nowait()
        except queue.Empty:
            pass
        else:
            self.sign_out_busy = False
            self.sign_out_button.configure(state="normal")
            if success:
                self.secret.delete(0, tk.END)
                self.status.set("Signed out · disconnected")
            else:
                self.status.set("Sign-out incomplete · local activity stopped")
            self.message.set(detail)
        self.after(200, self._drain_sync_results)

    def run_demo_bot(self) -> None:
        if self.connected_environment != "DEMO" or self.demo_busy or self.sync_busy or self.test_busy or self.sign_out_busy or not self.save():
            return
        self.demo_busy = True
        self.next_demo_at = time.monotonic() + 900
        website, endpoint, armed = self.config_data["website_url"], self.config_data["mcp_url"], self.demo_arm.get()
        self.status.set("Checking EURUSD DEMO bot setup" + (" · armed" if armed else " · dry run"))

        def work() -> None:
            journal = None
            try:
                key, token = read_secret(MCP_CREDENTIAL), read_secret(DEVICE_CREDENTIAL)
                if not key or not token:
                    raise ValueError("Save the MT5 MCP key and pair this device first")
                APP_DIR.mkdir(parents=True, exist_ok=True)
                journal = Journal(APP_DIR / "demo-bot.sqlite")
                outcome = asyncio.run(run_demo_cycle(CloudClient(website, timeout=30), token, endpoint, key, journal, armed))
                self.demo_results.put((True, f"{outcome.status.upper()}: {outcome.reason or 'Broker reconciliation recorded the outcome.'}"))
            except Exception as error:
                self.demo_results.put((False, bot_error_detail(error)))
            finally:
                if journal is not None:
                    journal.close()

        threading.Thread(target=work, daemon=True).start()

    def toggle_auto_sync(self) -> None:
        if self.sign_out_busy:
            return
        self.sync_enabled = not self.sync_enabled
        self.auto_sync_button.configure(text="Pause automatic sync" if self.sync_enabled else "Resume automatic sync")
        self.save()
        if self.sync_enabled:
            self.sync_snapshot()
        else:
            def report_pause() -> None:
                try:
                    token = read_secret(DEVICE_CREDENTIAL)
                    if token:
                        CloudClient(self.config_data["website_url"]).report_status(token, "PAUSED")
                except Exception:
                    pass
            threading.Thread(target=report_pause, daemon=True).start()

    def sign_out(self) -> None:
        if self.sign_out_busy:
            return
        self.sync_enabled = False
        self.auto_sync_button.configure(text="Resume automatic sync")
        self._set_connected_environment(None)
        if not self.save():
            return
        if self.sync_busy or self.demo_busy or self.test_busy:
            self.status.set("Sign-out waiting · scheduled activity stopped")
            self.message.set("The current sync or demo bot cycle is still running. Wait for it to finish, then select Sign out and disconnect again.")
            return
        self.sign_out_busy = True
        self.sign_out_button.configure(state="disabled")
        self.status.set("Signing out · stopping connector access")

        def work() -> None:
            try:
                token = read_secret(DEVICE_CREDENTIAL)
                if token:
                    cloud = CloudClient(self.config_data["website_url"])
                    sign_out_device(cloud, token, (DEVICE_CREDENTIAL, MCP_CREDENTIAL), delete_secret)
                else:
                    delete_secret(MCP_CREDENTIAL)
                self.sign_out_results.put((True, "Signed out. Pair this device again before syncing or running the demo bot. Existing MT5 positions are unaffected."))
            except Exception as error:
                self.sign_out_results.put((False, f"Could not fully sign out: {type(error).__name__}: {str(error)[:180]}. Automatic sync and demo bot are off. Retry here, or revoke this device on the website."))

        threading.Thread(target=work, daemon=True).start()

    def _scheduled_sync(self) -> None:
        if not self.close_pending and self.demo_arm.get() and self.demo_watch.get() and not self.demo_busy and time.monotonic() >= self.next_demo_at:
            self.run_demo_bot()
        if self.sync_enabled and not self.sync_busy and not self.demo_busy:
            self.sync_snapshot()
        self.after(15_000, self._scheduled_sync)

def run() -> None:
    lock = SingleInstanceLock(APP_DIR / "connector.lock")
    try:
        lock.acquire()
    except InstanceAlreadyRunning as error:
        messagebox.showinfo("TradeRelayCity is already running", str(error))
        return
    try:
        ConnectorApp().mainloop()
    finally:
        lock.release()

if __name__ == "__main__":
    run()
