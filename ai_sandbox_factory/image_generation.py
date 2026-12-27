"""Optional local image generation and editing for Hermes."""
from . import voice_input

DEFAULTS = {'image_generation': False, 'image_port': '', 'image_model': ''}
LABEL = 'Image generation'
ENABLE = 'Generate and edit images locally'


def local_port(value):
    text = str(value).strip()
    if not text.isascii() or not text.isdigit() or len(text) > 5 or not 1 <= int(text) <= 65535:
        raise ValueError('Enter an image server port from 1 to 65535.')
    return int(text)


def settings(values):
    result = {**DEFAULTS, **{k: values[k] for k in DEFAULTS if k in values}}
    if type(result['image_generation']) is not bool:
        raise ValueError('Image generation must be on or off.')
    for key in ('image_port', 'image_model'):
        item = result[key]
        if key == 'image_port' and type(item) is int:
            item = str(item)
        if not isinstance(item, str) or len(item) > 256 or (item and not item.isprintable()):
            raise ValueError('Image settings must be plain text of at most 256 characters.')
        result[key] = item.strip()
    if result['image_generation']:
        result['image_port'] = str(local_port(result['image_port']))
        if not result['image_model']:
            raise ValueError('Choose an image model or enter its ID.')
    return result


def port(config):
    values = config.get('options') or {}
    if values.get('image_generation'):
        if config.get('primary_agent') != 'hermes':
            raise ValueError('Local image generation requires Hermes.')
        return int(settings(values)['image_port'])


def runtime(config):
    from .inference import PORT, local_route_id
    if number := port(config):
        return {'base_url': f'http://127.0.0.1:{PORT}/r/{local_route_id(number)}/v1',
                'model': config['options']['image_model'].strip()}


def discover(body):
    if not isinstance(body, dict) or set(body) != {'port'}:
        raise ValueError('Supply only the local image server port.')
    number = local_port(body['port'])
    try:
        data, _ = voice_input._get(f'http://127.0.0.1:{number}/v1/models')
    except ValueError:
        raise ValueError(f'Could not read the image catalogue on port {number}. Check the server or enter the model ID.') from None
    rows = data.get('data') if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise ValueError('Expected a list of image models. Check the port or enter the model ID.')
    models = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        model, arch = row.get('id'), row.get('architecture', row)
        if not isinstance(arch, dict) or not isinstance(model, str) or not 0 < len(model) <= 256:
            continue
        inputs, outputs = arch.get('input_modalities'), arch.get('output_modalities')
        if (isinstance(inputs, list) and 'text' in inputs and isinstance(outputs, list)
                and 'image' in outputs and model.strip() == model and model.isprintable()):
            models.add(model)
    return {'models': sorted(models)}
