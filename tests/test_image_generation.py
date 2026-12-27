"""Optional Hermes images share the local gateway without changing chat discovery."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ai_sandbox_factory import image_generation, inference, settings_controls, settings_plan, voice_input
from ai_sandbox_factory.sandbox_options import options


class ImageGeneration(unittest.TestCase):
    def config(self, **changes):
        return {'primary_agent': 'hermes', 'network': 'allowlist', 'engine': 'podman',
                'options': options(dict(image_generation=True, image_port='9123', image_model='test-image') | changes)}

    def test_only_advertised_generation_models_on_selected_port(self):
        image = {'id': 'test-image', 'architecture': {'input_modalities': ['text'], 'output_modalities': ['image']}}
        rows = [image, image, {'id': 'vision', 'input_modalities': ['image'], 'output_modalities': ['text']},
                {'id': 'upscale', 'input_modalities': ['image'], 'output_modalities': ['image']}, {'id': 'unknown'}]
        with patch.object(voice_input, '_get', return_value=({'data': rows}, '')) as request:
            self.assertEqual(image_generation.discover({'port': '9123'}), {'models': ['test-image']})
            for invalid in ('0', '65536', 'example.org', '80/v1', '8000-8100'):
                with self.assertRaises(ValueError):
                    image_generation.discover({'port': invalid})
            request.assert_called_once_with('http://127.0.0.1:9123/v1/models')

    def test_routes_and_revocation(self):
        config = self.config()
        self.assertEqual(image_generation.runtime(config),
                         {'base_url': 'http://127.0.0.1:19431/r/local-9123/v1', 'model': 'test-image'})
        self.assertEqual(inference.routes(config)['local-9123']['operations'],
                         [{'method': 'POST', 'path': '/v1/images/' + key} for key in ('generations', 'edits')])
        rules = 'example.test:443\nlocal-model.internal:9123\n'
        disabled = self.config(image_generation=False)
        self.assertFalse(image_generation.runtime(disabled))
        self.assertNotIn('local-9123', inference.routes(disabled))
        self.assertEqual(voice_input.allowlist(disabled, rules, config), 'example.test:443\n')
        shared = self.config(voice_input=True, voice_input_port='9123', voice_input_model='asr')
        shared['local_model_ports'] = '9123'
        self.assertEqual({op['path'] for op in inference.routes(shared)['local-9123']['operations']
                          if op['method'] == 'POST'},
                         {'/v1/images/generations', '/v1/images/edits', '/v1/chat/completions',
                          '/v1/audio/transcriptions'})
        shared['options']['image_generation'] = False
        self.assertEqual(voice_input.allowlist(shared, rules, config), rules)
        paths = {op['path'] for op in inference.routes(shared)['local-9123']['operations']}
        self.assertIn('/v1/chat/completions', paths)
        self.assertIn('/v1/audio/transcriptions', paths)
        self.assertFalse(any('/images/' in path for path in paths))

    def test_edit_preserves_voice_and_other_drafts(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            (state / 'allowlist.txt').write_text('local-model.internal:9123\n')
            config = self.config(voice_input=True, voice_input_port='9123', voice_input_model='asr')
            descriptor = next(row for row in settings_controls.describe(config, state) if row['id'] == 'models')
            self.assertEqual(descriptor['groups'][-1], settings_controls.IMAGE_GROUP)
            fields = {f['key'] for f in descriptor['fields'] if f['group'] == 'image-generation'}
            self.assertEqual(fields, set(image_generation.DEFAULTS))
            change = settings_plan.normalize(config, state, {'image_generation': False})
            self.assertEqual(change['options'], {**config['options'], 'image_generation': False})
            self.assertNotIn('allowlist', change)

    def test_disabled_by_default_and_only_available_in_hermes(self):
        self.assertFalse(options()['image_generation'])
        for agent in ('pi', 'opencode', 'codex', 'claude', 'agy'):
            groups = settings_controls.groups({'primary_agent': agent})
            self.assertFalse(any(f.key in image_generation.DEFAULTS for _, fields in groups.values() for f in fields))
            with self.assertRaisesRegex(ValueError, 'requires Hermes'):
                inference.routes(dict(self.config(), primary_agent=agent))
