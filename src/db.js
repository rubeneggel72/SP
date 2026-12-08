const mongoose = require('mongoose');

async function connectDB(uri) {
  await mongoose.connect(uri);
}

function baseCrm() {
  return mongoose.connection.useDb('CRM', { useCache: true });
}

function baseProyectos() {
  return mongoose.connection.useDb('Proyectos', { useCache: true });
}

module.exports = { connectDB, baseCrm, baseProyectos };
