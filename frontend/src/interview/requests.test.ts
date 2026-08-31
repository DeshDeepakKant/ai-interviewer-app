import { expect, it } from 'vitest'
import { isAboutRepeating, requestIn } from './requests'

it.each([
  'what do you mean by state',
  'um could you please explain it again',
  'which function are you talking about',
  'do you mean the backend or the frontend',
  'I have a doubt',
  "I didn't understand the question",
  'okay so should I explain the whole flow',
  'give me a minute',
  'one second please',
  'is it about the login page?',
  'what is a state graph',
  'should i also cover the worker',
])('hears a doubt in "%s"', (said) => expect(requestIn(said)).toBe('ask'))

it.each([
  'Sorry, can you repeat the question?',
  'repeat the question please',
  'could you read it again',
  'say that again please',
  "I didn't hear the question, can you repeat it",
  'pardon',
])('hears a wish to hear it again in "%s"', (said) => expect(requestIn(said)).toBe('repeat'))

it.each([
  'can you repeat it in simpler words',
  'can you repeat what you said about the worker',
])('leaves "%s" to the interviewer', (said) => expect(requestIn(said)).toBe('ask'))

it.each([
  'next question please',
  "I don't know",
  "okay let's move on to the next question",
  'can we skip this one',
  'I do not know this one. Next question please.',
  'no idea',
])('hears a wish to move on in "%s"', (said) => expect(requestIn(said)).toBe('move_on'))

it.each([
  '',
  'it waits longer after every failure and then gives up',
  'what we did was put a cache in front of it',
  'when a user logs in we create a session',
  'how it works is that each node returns a part of the state',
  'I used Redis because it was already there',
  'so the state is a typed dictionary',
  'we skip the cache when it is empty',
  'the router then picks the next question from the list',
  'I do not know the exact number but it retries five times and then gives up',
  'could be a problem when two workers take the same job',
  'can you imagine two users sending the same request at the same time, then the second one waits for the lock and reads the stored result?',
])('takes "%s" for a part of the answer', (said) => expect(requestIn(said)).toBeNull())

it.each([
  ['can you please repeat the question hello can you see me', true],
  ['sorry could you say that again', true],
  ["I didn't hear you", true],
  ['Sure, I’ll repeat the question for you.', true],
  ['what do you mean by state', false],
  ['Yes, I can hear you.', false],
])('knows whether "%s" is about hearing it again', (said, expected) =>
  expect(isAboutRepeating(said)).toBe(expected),
)
