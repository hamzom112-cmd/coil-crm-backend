require('dotenv').config();
const express = require('express');
const cors = require('cors');

const errorHandler = require('./middleware/errorHandler');
const { startSegmentCron } = require('./jobs/segmentCron');

const authRoutes = require('./routes/auth');
const customerRoutes = require('./routes/customers');
const purchaseRoutes = require('./routes/purchases');
const segmentRoutes = require('./routes/segments');
const communicationRoutes = require('./routes/communication');
const dashboardRoutes = require('./routes/dashboard');
const migrationRoutes = require('./routes/migration');
const productRoutes = require('./routes/products');
const syncRoutes = require('./routes/sync');

const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

app.use('/api/auth', authRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/purchases', purchaseRoutes);
app.use('/api/segments', segmentRoutes);
app.use('/api/communication', communicationRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/migration', migrationRoutes);
app.use('/api/products', productRoutes);
app.use('/api/sync', syncRoutes);

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errorHandler);

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Coil CRM API listening on port ${PORT}`);
  startSegmentCron();
});
