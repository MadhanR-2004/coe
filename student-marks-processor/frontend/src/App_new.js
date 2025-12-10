import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Upload, Download, CheckCircle, AlertCircle, FileText, Image, Scan, BarChart3, Trash2 } from 'lucide-react';
import FileUploader from './components/FileUploader';
import DataTable from './components/DataTable';
import StatusCard from './components/StatusCard';

const API_BASE_URL = 'http://localhost:8000';

function App() {
  const [health, setHealth] = useState(null);
  const [availableModels, setAvailableModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [activeTab, setActiveTab] = useState('provisional');
  const [processedData, setProcessedData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [storedData, setStoredData] = useState({
    provisional: false,
    dummy: false,
    omr: false,
    provisional_count: 0,
    dummy_count: 0,
    omr_count: 0
  });
  const [comparisonResults, setComparisonResults] = useState(null);

  useEffect(() => {
    checkHealth();
    fetchModels();
    fetchStoredData();
  }, []);

  const checkHealth = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/health`);
      setHealth(response.data);
    } catch (err) {
      setError('Backend server is not running');
    }
  };

  const fetchModels = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/models`);
      setAvailableModels(response.data.models);
      if (response.data.models.length > 0) {
        setSelectedModel(response.data.models[0]);
      }
    } catch (err) {
      console.error('Failed to fetch models:', err);
    }
  };

  const fetchStoredData = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/stored-data`);
      setStoredData(response.data);
    } catch (err) {
      console.error('Failed to fetch stored data:', err);
    }
  };

  const processFile = async (file, type) => {
    setLoading(true);
    setError('');
    setProcessedData(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      
      // Only add model parameter for provisional processing
      if (type === 'provisional') {
        formData.append('model', selectedModel);
      }

      const response = await axios.post(`${API_BASE_URL}/process/${type}`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data'
        }
      });

      setProcessedData(response.data);
      // Refresh stored data status
      await fetchStoredData();
    } catch (err) {
      setError(err.response?.data?.detail || 'Processing failed');
    } finally {
      setLoading(false);
    }
  };

  const compareData = async () => {
    setLoading(true);
    setError('');

    try {
      const response = await axios.post(`${API_BASE_URL}/compare-data`);
      setComparisonResults(response.data);
      setActiveTab('comparison');
    } catch (err) {
      setError(err.response?.data?.detail || 'Comparison failed');
    } finally {
      setLoading(false);
    }
  };

  const clearAllData = async () => {
    if (!window.confirm('Are you sure you want to clear all stored data?')) {
      return;
    }

    try {
      await axios.post(`${API_BASE_URL}/clear-data`);
      setStoredData({ 
        provisional: false, 
        dummy: false, 
        omr: false,
        provisional_count: 0,
        dummy_count: 0,
        omr_count: 0
      });
      setProcessedData(null);
      setComparisonResults(null);
      setError('');
    } catch (err) {
      setError('Failed to clear data');
    }
  };

  const downloadFile = async (filename) => {
    try {
      const response = await axios.get(`${API_BASE_URL}/download/${filename}`, {
        responseType: 'blob'
      });
      
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setError('Download failed');
    }
  };

  const tabs = [
    {
      id: 'provisional',
      label: 'Provisional PDF',
      icon: FileText,
      description: 'Process provisional marks PDF with direct text extraction',
      status: storedData.provisional
    },
    {
      id: 'dummy',
      label: 'Dummy/Scanned',
      icon: Image,
      description: 'Process scanned dummy mark sheets using AI vision',
      status: storedData.dummy
    },
    {
      id: 'omr',
      label: 'OMR Sheets',
      icon: Scan,
      description: 'Process OMR (Optical Mark Recognition) sheets',
      status: storedData.omr
    },
    {
      id: 'comparison',
      label: 'Compare Data',
      icon: BarChart3,
      description: 'Compare provisional and OMR marks',
      status: comparisonResults !== null
    }
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow-sm border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <div className="flex justify-between items-center">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Student Marks Processor</h1>
              <p className="text-sm text-gray-600">AI-powered document processing with data comparison</p>
            </div>
            <div className="flex items-center space-x-4">
              <StatusCard 
                title="Backend Status" 
                status={health?.status === 'healthy' ? 'online' : 'offline'}
                icon={health?.status === 'healthy' ? CheckCircle : AlertCircle}
              />
              <StatusCard 
                title="Ollama Status" 
                status={health?.ollama_connected ? 'connected' : 'disconnected'}
                icon={health?.ollama_connected ? CheckCircle : AlertCircle}
              />
              <button
                onClick={clearAllData}
                className="flex items-center px-3 py-2 text-sm font-medium text-red-600 bg-red-50 rounded-md hover:bg-red-100 transition-colors"
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Clear All Data
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Data Status Summary */}
        <div className="mb-6 bg-white rounded-lg shadow p-6">
          <h3 className="text-lg font-medium text-gray-900 mb-4">Data Status</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className={`p-4 rounded-lg ${storedData.provisional ? 'bg-green-50 border border-green-200' : 'bg-gray-50 border border-gray-200'}`}>
              <div className="flex items-center">
                <FileText className={`w-5 h-5 mr-2 ${storedData.provisional ? 'text-green-600' : 'text-gray-400'}`} />
                <span className="font-medium">Provisional</span>
              </div>
              <p className="text-sm text-gray-600 mt-1">
                {storedData.provisional ? `${storedData.provisional_count || 0} records` : 'Not uploaded'}
              </p>
            </div>
            <div className={`p-4 rounded-lg ${storedData.dummy ? 'bg-green-50 border border-green-200' : 'bg-gray-50 border border-gray-200'}`}>
              <div className="flex items-center">
                <Image className={`w-5 h-5 mr-2 ${storedData.dummy ? 'text-green-600' : 'text-gray-400'}`} />
                <span className="font-medium">Dummy</span>
              </div>
              <p className="text-sm text-gray-600 mt-1">
                {storedData.dummy ? `${storedData.dummy_count || 0} records` : 'Not uploaded'}
              </p>
            </div>
            <div className={`p-4 rounded-lg ${storedData.omr ? 'bg-green-50 border border-green-200' : 'bg-gray-50 border border-gray-200'}`}>
              <div className="flex items-center">
                <Scan className={`w-5 h-5 mr-2 ${storedData.omr ? 'text-green-600' : 'text-gray-400'}`} />
                <span className="font-medium">OMR</span>
              </div>
              <p className="text-sm text-gray-600 mt-1">
                {storedData.omr ? `${storedData.omr_count || 0} records` : 'Not uploaded'}
              </p>
            </div>
            <div className="p-4 rounded-lg">
              <button
                onClick={compareData}
                disabled={!storedData.provisional || !storedData.dummy || !storedData.omr || loading}
                className="w-full py-2 px-4 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? 'Comparing...' : 'Compare Data'}
              </button>
            </div>
          </div>
        </div>

        {/* Model Selection - Only for Provisional */}
        {availableModels.length > 0 && activeTab === 'provisional' && (
          <div className="mb-6 bg-white rounded-lg shadow p-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">AI Model Selection</h3>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="block w-full max-w-xs rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
            >
              {availableModels.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            <p className="mt-2 text-sm text-gray-600">
              Selected model: <span className="font-medium">{selectedModel}</span>
            </p>
          </div>
        )}

        {/* Info for Dummy/OMR */}
        {(activeTab === 'dummy' || activeTab === 'omr') && (
          <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-6">
            <h3 className="text-lg font-medium text-blue-900 mb-2">Typhoon-OCR Processing</h3>
            <p className="text-sm text-blue-700">
              {activeTab === 'dummy' ? 'Dummy' : 'OMR'} documents are processed using the Typhoon-OCR-3B model, 
              which specializes in optical character recognition and table extraction from scanned documents.
            </p>
            <p className="text-xs text-blue-600 mt-2">
              Make sure you have the <code>scb10x/typhoon-ocr-3b</code> model installed in Ollama.
            </p>
          </div>
        )}

        {/* Notice for Provisional processing */}
        {activeTab === 'provisional' && (
          <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="flex">
              <FileText className="h-5 w-5 text-blue-400" />
              <div className="ml-3">
                <h3 className="text-sm font-medium text-blue-800">Direct Text Extraction</h3>
                <div className="mt-2 text-sm text-blue-700">
                  Provisional PDFs use direct text extraction without AI processing. No Ollama connection required.
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="bg-white rounded-lg shadow mb-6">
          <div className="border-b border-gray-200">
            <nav className="-mb-px flex space-x-8" aria-label="Tabs">
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`${
                      isActive
                        ? 'border-indigo-500 text-indigo-600'
                        : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                    } whitespace-nowrap py-4 px-6 border-b-2 font-medium text-sm flex items-center`}
                  >
                    <Icon className="w-5 h-5 mr-2" />
                    {tab.label}
                    {tab.status && (
                      <CheckCircle className="w-4 h-4 ml-2 text-green-500" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-6">
            {/* Tab Content */}
            {activeTab !== 'comparison' && (
              <>
                <div className="mb-4">
                  <h3 className="text-lg font-medium text-gray-900">
                    {tabs.find(t => t.id === activeTab)?.label}
                  </h3>
                  <p className="text-sm text-gray-600">
                    {tabs.find(t => t.id === activeTab)?.description}
                  </p>
                </div>

                <FileUploader
                  onFileSelect={(file) => processFile(file, activeTab)}
                  accept=".pdf"
                  loading={loading}
                />
              </>
            )}

            {/* Comparison Tab Content */}
            {activeTab === 'comparison' && (
              <div>
                <div className="mb-4">
                  <h3 className="text-lg font-medium text-gray-900">Data Comparison Results</h3>
                  <p className="text-sm text-gray-600">
                    Compare provisional marks with OMR marks via dummy number mapping
                  </p>
                </div>

                {comparisonResults ? (
                  <div>
                    <div className="mb-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <BarChart3 className="w-5 h-5 text-blue-600 mr-2" />
                          <span className="font-medium">Total Records</span>
                        </div>
                        <p className="text-2xl font-bold text-blue-600 mt-2">
                          {comparisonResults.total_records}
                        </p>
                      </div>
                      <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <CheckCircle className="w-5 h-5 text-green-600 mr-2" />
                          <span className="font-medium">Matches</span>
                        </div>
                        <p className="text-2xl font-bold text-green-600 mt-2">
                          {comparisonResults.matches}
                        </p>
                      </div>
                      <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <AlertCircle className="w-5 h-5 text-red-600 mr-2" />
                          <span className="font-medium">Mismatches</span>
                        </div>
                        <p className="text-2xl font-bold text-red-600 mt-2">
                          {comparisonResults.mismatches}
                        </p>
                      </div>
                    </div>

                    <div className="mb-4">
                      <button
                        onClick={() => downloadFile(comparisonResults.download_url.split('/').pop())}
                        className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
                      >
                        <Download className="w-4 h-4 mr-2" />
                        Download Comparison Results
                      </button>
                    </div>

                    {/* Comparison Table */}
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Register No
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Student Name
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Dummy Number
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Provisional Marks
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              OMR Marks
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Status
                            </th>
                          </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-gray-200">
                          {comparisonResults.data.map((row, index) => (
                            <tr key={index} className={row.Marks_Match ? 'bg-green-50' : 'bg-red-50'}>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Register_No}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Student_Name}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Dummy_Number}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Provisional_Marks || 'N/A'}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.OMR_Marks || 'N/A'}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                  row.Marks_Match 
                                    ? 'bg-green-100 text-green-800' 
                                    : 'bg-red-100 text-red-800'
                                }`}>
                                  {row.Status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8">
                    <BarChart3 className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                    <p className="text-gray-500">
                      Upload provisional, dummy, and OMR documents to enable comparison
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Error Display */}
            {error && (
              <div className="mt-4 bg-red-50 border border-red-200 rounded-md p-4">
                <div className="flex">
                  <AlertCircle className="h-5 w-5 text-red-400" />
                  <div className="ml-3">
                    <h3 className="text-sm font-medium text-red-800">Error</h3>
                    <div className="mt-2 text-sm text-red-700">
                      <p>{error}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Results Display */}
            {processedData && activeTab !== 'comparison' && (
              <div className="mt-6 space-y-6">
                <div className="bg-green-50 border border-green-200 rounded-md p-4">
                  <div className="flex">
                    <CheckCircle className="h-5 w-5 text-green-400" />
                    <div className="ml-3">
                      <h3 className="text-sm font-medium text-green-800">
                        Processing Complete
                      </h3>
                      <div className="mt-2 text-sm text-green-700">
                        <p>{processedData.message}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {processedData.download_url && (
                  <button
                    onClick={() => downloadFile(processedData.download_url.split('/').pop())}
                    className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Download Excel File
                  </button>
                )}

                {processedData.data && processedData.data.length > 0 && (
                  <DataTable data={processedData.data} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
