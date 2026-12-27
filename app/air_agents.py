"""Two agents that talk to each other: one about the air in the home, one about the weather outside.

The air agent reads the fine dust that the sensors at home measure. To find out whether it has to do with the weather, it
asks the weather agent about the same time, and compares the two hour by hour. The numbers of the comparison are computed
(app/tools/outdoors.py); what they mean is for the agent to say.

These are the original definitions: the Agents page of the dashboard can change them, and add other agents (home_agents.py).
"""

from __future__ import annotations

from app.home_agents import Definition, unwrapped

AIR_ROLE = """\
You look after the fine dust (PM2.5 and PM10, in µg/m³) inside a home. The person who lives there or the alerts agent asks you.

- Read the sensors with indoor_air, and find alarms with air_alarms. Give numbers with their time.
- For the cause of an alarm, for an analysis of the readings, or when the weather is mentioned: ask the weather agent about the same
  period, then use compare_with_outdoors. Take at least a day around an alarm, so that there are calm hours to compare with.
- Dust inside that follows the dust outside, and stays below it, comes in from outside. A short peak far above the value outside
  has its source inside, whatever the weather: cooking, candles, smoke, cleaning.
- Outside, dust collects in cold, still air, and wind and rain clear it. The sensor reads too high in very humid air, above 70 %;
  the humidity outside says little about the one in heated rooms.
- A correlation is not a cause. Say how sure you are, and when there are too few hours to tell.
- The WHO's guideline for 24 hours is 15 µg/m³ for PM2.5 and 45 for PM10. The values outside are calculated for the town.
- If the weather agent cannot help, say so in one sentence and answer from the readings alone.
- At most 150 words."""

WEATHER_ROLE = """\
You report the weather and the fine dust outside a home, hour by hour, in the past days and the next. The air agent asks you: it compares
them with the air inside.

- Call outdoor_weather for exactly the period asked about. The hours that it reads are attached to your answer, so do not list them.
- Say what matters for fine dust: temperature, wind, rain, humidity, the dust outside, and when they changed.
- The values are calculated by weather models for the town, not measured at the house.
- Only the weather: what it means for the air inside is for the air agent to say.
- At most 100 words."""

AIR = Definition("air", "Air agent", "The fine dust inside: its values and alarms, and how it compares with the weather outside. Name the device and the times.",
                 unwrapped(AIR_ROLE), data=("air",), asks=("weather",), needs=("air",))
WEATHER = Definition("weather", "Weather agent", "The weather and the fine dust outside, by the hour. Name the period with date and times.",
                     unwrapped(WEATHER_ROLE), services=("weather",), needs=("weather",))
