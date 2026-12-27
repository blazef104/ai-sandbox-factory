"""Optional local image model selection for Hermes."""
import asyncio

from textual import on, work
from textual.containers import Vertical
from textual.widgets import Button, Input, Label, Select, Static

from . import image_generation
from .tui_widgets import active_ui_owner, live_event_control, live_ui_owner


class ImageDiscovery(Vertical):
    DEFAULT_CSS = 'ImageDiscovery, ImageDiscovery Static { height: auto; }'

    def __init__(self, collect, choose):
        super().__init__(classes='spaced-form-fields')
        self.collect, self.choose = collect, choose
        self.target = self.owner = None

    def compose(self):
        yield Button('Find image models', id='find-image-model')
        yield Select([], prompt='Choose an image model', id='pick-image-model')
        yield Static('Find models on the local server or enter a model ID.', classes='setting-help')
        yield Static('', id='image-status', markup=False)

    def on_mount(self):
        self.refresh_target(self.collect())

    def refresh_target(self, values):
        self.display = bool(values['image_generation'])
        target = values['image_port'].strip() if self.display else ''
        if self.target == target:
            return
        self.target, self.owner = target, None
        self.query_one(Button).disabled = not target
        self.query_one(Select).display = False
        self.query_one('#image-status', Static).update('')

    @on(Select.Changed, '#pick-image-model')
    def chosen(self, event):
        if (live_event_control(self, event.select) and self.display and event.select.display
                and event.value is not Select.NULL and event.value == event.select.value
                and self.target == self.collect()['image_port'].strip()):
            self.choose(str(event.value))

    @on(Button.Pressed, '#find-image-model')
    @work(exclusive=True)
    async def find(self):
        if not active_ui_owner(self):
            return
        self.owner = owner = object()
        port = self.target
        status = self.query_one('#image-status', Static)
        status.update('Finding image models…')
        picker = self.query_one(Select)
        picker.display = False
        try:
            rows = (await asyncio.to_thread(image_generation.discover, {'port': port}))['models']
            message = '' if rows else 'No results. Enter a model ID manually.'
        except ValueError as error:
            message, rows = str(error), []
        if not live_ui_owner(self) or self.owner is not owner or self.collect()['image_port'].strip() != port:
            return
        picker.set_options([(row, row) for row in rows])
        picker.display = bool(rows)
        status.update(message)


class ImageFields(Vertical):
    DEFAULT_CSS = 'ImageFields { height: auto; }'

    def __init__(self, selected):
        super().__init__(classes='spaced-form-fields')
        self.selected = selected
        self.display = selected['image_generation']

    def compose(self):
        yield Label('Image server port')
        yield Input(value=self.selected['image_port'], id='image-port')
        yield Label('Image model ID')
        yield Input(value=self.selected['image_model'], id='image-model')
        yield ImageDiscovery(self.collect, self.choose)

    def collect(self):
        return {'image_generation': self.display,
                'image_port': self.query_one('#image-port', Input).value.strip(),
                'image_model': self.query_one('#image-model', Input).value.strip()}

    def choose(self, model):
        self.query_one('#image-model', Input).value = model

    @on(Input.Changed, '#image-port')
    def refresh_port(self):
        self.query_one(ImageDiscovery).refresh_target(self.collect())
