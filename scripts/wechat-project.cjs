const project = require('../project.config.json')

// The repository includes both client and server. IDE fixtures and uploads contain only the client.
function standaloneProject() {
  const { cloudfunctionRoot, cloudfunctionTemplateRoot, ...client } = project
  return { ...client, miniprogramRoot: 'miniprogram/', srcMiniprogramRoot: 'miniprogram/' }
}

module.exports = { clientRoot: project.miniprogramRoot, standaloneProject }
