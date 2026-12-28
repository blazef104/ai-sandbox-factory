"""Preview explicitly requested chat servers and bind a choice to its generated provider."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import re
import subprocess

from . import hosted_models, inference

MAX_PORTS = 8


def _text(value):
    return isinstance(value, str) and value and value.strip() == value and value.isprintable()


def selection(value, ports):
    """A Simple selection grants just its own server, even after a multi-port lookup."""
    if (not isinstance(value, dict) or set(value) != {'port', 'id'}
            or type(value['port']) is not int or not 1 <= value['port'] <= 65535
            or not _text(value['id']) or str(value['port']) != ports):
        raise ValueError('Choose a chat model on the selected local server. Run Find models again if the port changed.')
    return dict(value)


def activate(service, draft, log):
    """Run after creation commits, still under its lock. An offline model is repairable."""
    name = draft['name']
    try:
        config = service.pi_config(name)
        choice = selection(draft['_local_selection'], config.get('local_model_ports'))
        port, identifier = choice['port'], choice['id']
        # The local adapter owns provider IDs. Match only a current, unedited
        # entry from this server, then recheck its endpoint under the writer lock.
        catalogue = hosted_models.request(config, 'local-catalogue', localPorts=[port])
        matches = [row['provider'] for row in catalogue['models'] if row['id'] == identifier]
        if len(matches) != 1:
            raise ValueError(f'The sandbox did not find a unique match for {identifier} on port {port}.')
        expected = {'provider': matches[0], 'model': identifier}
        endpoint = f'http://127.0.0.1:{inference.PORT}/r/{inference.local_route_id(port)}/v1'
        result = hosted_models.request(config, 'select', **expected, localPorts=[port], expectedEndpoint=endpoint)
        if result != expected or hosted_models.request(config, 'current-selection') != expected:
            raise ValueError('The saved model did not match the reviewed selection.')
        log(f'Selected {identifier} on local port {port}.')
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        message = (f'Created {name}, but could not confirm the selected local model. {error} '
                   'Open Models and check the selection before opening the client.')
        log(message)
        return message


class _Status(ValueError):
    def __init__(self, status):
        self.needs_key = status in (401, 403)
        super().__init__(f'HTTP {status} {http.client.responses.get(status, "")}'.rstrip())


def _get(port, path):
    # Match the local provider's discovery limits. No redirects, environment
    # proxies, credential lookup, response diagnostics from arbitrary services,
    # or hostname supplied by the caller.
    client = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
    try:
        client.request('GET', path)
        response = client.getresponse()
        if response.status != 200:
            raise _Status(response.status)
        data = response.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError(f'{path} exceeds the local provider’s 1 MiB discovery limit.')
        try:
            return json.loads(data)
        except (ValueError, RecursionError):
            raise ValueError(f'{path} did not return valid JSON.') from None
    finally:
        client.close()


def _chat(row):
    capabilities = row.get('capabilities')
    if isinstance(capabilities, dict) and capabilities.get('chat') is False:
        return False
    architecture = row.get('architecture', row)
    if isinstance(architecture, dict):
        for field in ('input_modalities', 'output_modalities'):
            modes = architecture.get(field)
            if isinstance(modes, list) and modes and 'text' not in modes:
                return False
    labels = row.get('labels')
    if row.get('owned_by') == 'lemonade' and isinstance(labels, list) and 'chat' not in labels:
        return not any(label in ('transcription', 'embeddings', 'embedding', 'reranking', 'image', 'tts',
                                 'audio-generation', 'classification', 'classifier', '3d', 'video') for label in labels)
    return True


def _context(row):
    return any(type(value) is int and 0 < value < 2**53
               for value in (row.get('context_length'), row.get('max_model_len')))


def _models(port):
    body = _get(port, '/v1/models')
    rows = body.get('data') if isinstance(body, dict) else None
    if not isinstance(rows, list) or not all(isinstance(row, dict) and _text(row.get('id')) for row in rows):
        raise ValueError('Expected /v1/models to return a data list with a model ID for each entry.')
    if len({row['id'] for row in rows}) != len(rows):
        raise ValueError('The server returned duplicate model IDs. Give each model a unique ID.')
    chat = [row for row in rows if _chat(row)]
    if not chat:
        raise ValueError('The server listed no chat models. Load a chat model and try again.')
    # The in-sandbox adapter defers the whole endpoint during a model transition.
    for row in chat:
        status = row.get('status')
        state = row.get('state') or (status.get('value') if isinstance(status, dict) else None)
        if state is not None and state not in ('unknown', 'loaded', 'ready', 'running'):
            raise ValueError('A model is not ready. Wait for the server to finish loading and try again.')
    ready = [row for row in chat if _context(row)]
    if not ready and len(rows) == 1:
        # A llama.cpp server may report its usable context only in /props.
        props = _get(port, '/props')
        defaults = props.get('default_generation_settings') if isinstance(props, dict) else None
        if isinstance(defaults, dict) and _context({'context_length': defaults.get('n_ctx')}):
            ready = chat
    if not ready:
        raise ValueError('No model reports a usable context length. Check the server’s model metadata.')
    return [{'id': row['id'], 'name': row['name'] if _text(row.get('name')) else row['id'],
             'port': port} for row in ready]


def _read_port(port):
    try:
        return _models(port), None
    except (OSError, ValueError, http.client.HTTPException) as error:
        needs_key = isinstance(error, _Status) and error.needs_key
        detail = 'Malformed HTTP response.' if isinstance(error, http.client.HTTPException) else str(error)
        hint = 'Add a key and choose a model after startup.' if needs_key else 'Check the local server and port.'
        return [], {'port': port, 'message': f'Port {port} — {detail} {hint}', 'needs_key': needs_key}


def discover(body):
    if not isinstance(body, dict) or set(body) != {'ports'} or not isinstance(body['ports'], str):
        raise ValueError('Enter the local server ports, separated by commas.')
    requested = body['ports'].split(',', MAX_PORTS)
    if len(requested) > MAX_PORTS:
        raise ValueError(f'Check up to {MAX_PORTS} local ports at a time. Split this list into smaller groups.')
    numbers = [part.strip() for part in requested]
    if any(not re.fullmatch('[0-9]{1,5}', part) or not 1 <= int(part) <= 65535 for part in numbers):
        raise ValueError('Enter individual ports from 1 to 65535 separated by commas, for example 8000,8080.')
    ports = list(dict.fromkeys(map(int, numbers)))
    models, errors = [], []
    with ThreadPoolExecutor(max_workers=min(MAX_PORTS, len(ports))) as pool:
        for rows, error in pool.map(_read_port, ports):
            models.extend(rows)
            if error:
                errors.append(error)
    return {'models': models, 'errors': errors}
