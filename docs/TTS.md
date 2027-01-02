# Text-to-speech

Patzer can read the coach and the lessons aloud. Out of the box it uses the
voices of the device it is opened on. Under *Admin → System → Text-to-speech*
an admin can add services with other voices, and choose the default for
everyone. Each player can pick another service and voice in *Settings → Voice*.

| Service | Runs | Needs | Languages |
|---|---|---|---|
| [Piper](https://github.com/OHF-Voice/piper1-gpl) | on your machine | server address | all of Patzer's, for the voices you download |
| [Kokoro](https://github.com/remsky/Kokoro-FastAPI) (Kokoro-FastAPI) | on your machine | server address | English, Spanish, French |
| [Supertonic](https://github.com/supertone-oss-archive/supertonic-py) (`supertonic serve`, archived by its authors and no longer updated, or [supertonic-server](https://github.com/ARahim3/supertonic-server)) | on your machine | server address | all of Patzer's but Persian |
| [Chatterbox](https://github.com/devnen/Chatterbox-TTS-Server) (Chatterbox-TTS-Server) | on your machine, best with a graphics card | server address | English, Spanish, German, Russian, French, Arabic, with its multilingual model |
| LocalAI and other servers with OpenAI's speech API | on your machine | server address; model and key if the server asks for them | those you tick |
| ElevenLabs | cloud | API key | all of Patzer's; Persian needs a newer model than the default `eleven_flash_v2_5`, such as `eleven_v4` |
| Google Cloud Text-to-Speech | cloud | API key | those Google lists for your key |
| Microsoft Azure Speech | cloud | key and region | those Azure lists for your region |

OpenAI's own cloud is not on the list: its speech models
[shut down on January 6, 2027](https://developers.openai.com/api/docs/deprecations).

- **Find on my network** looks for the local servers at their usual ports: in
  containers next to Patzer's (named `piper`, `kokoro`, `supertonic`,
  `chatterbox` or `localai`), on the machine Patzer runs on, and on the machines
  whose addresses it already has, such as the coach's. For any other machine,
  type its address. It does not scan the network, and saves nothing by itself.
- **Another service for some languages** splits the work, for example Kokoro for
  English and Piper for Bulgarian. A player's own pick counts for every language.
- **Test and listen** tries what is in the form before you save it.
- When a service does not answer, or has no voice for the language, the
  device's own voice reads instead.
- With a cloud service the text being read, players' names included, is sent to
  that service, and it may charge you for it. Patzer keeps recent audio in memory so that repeated lines
  are not paid for twice, and limits each player to 60 requests a minute.
- Keys stay on the server and are never shown again after saving.
- Voices from a service play through the browser's sound output, like the move sounds.

## Piper in a minute

```sh
python3 -m pip install 'piper-tts[http]'
python3 -m piper_tts.download_voices bg_BG-dimitar-medium en_US-lessac-medium
python3 -m piper_tts.http_server -m en_US-lessac-medium --host 0.0.0.0
```

Then enter `http://<that machine's address>:5000`. If Patzer runs in Docker, do
not use `localhost`: inside the container that is the container itself. Piper's
server has no password, so keep it on your own network.

## Supertonic in a minute

```sh
python3 -m pip install 'supertonic[serve]'
supertonic serve --host 0.0.0.0
```

Then enter `http://<that machine's address>:7788`. It downloads its model (about
400 MB) the first time. It has no password either.
