import algorithms from './algorithms.json'

type AlgorithmEntry = (typeof algorithms)[number] & { showInTopics?: boolean }

export const algorithmTopicLinks = (algorithms as AlgorithmEntry[])
  .filter(entry => entry.showInTopics === true)
  .map(({ id, name }) => ({ text: name, link: `/algo/topics/${id}.html` }))
