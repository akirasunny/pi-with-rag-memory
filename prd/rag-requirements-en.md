# Question 2: Implement Hybrid Vector and Keyword Retrieval RAG Using LlamaIndex

## 1. Build indexes

Read and chunk the source materials, build vector and keyword indexes, and display the chunk contents and their sources.

> Use Python and LlamaIndex to read and chunk the current project's login-related materials. Build a vector index and a BM25 keyword index using the same set of nodes. Use real embeddings, persist the indexes, and output the number of nodes and one sample chunk with its source.

## 2. Compare retrieval results

Use three retrieval methods to query "What is the validity period of a login session in minutes?" Display the top three results from each method, then use hybrid retrieval to generate an answer with sources.

> Use vector retrieval, BM25 retrieval, and RRF hybrid retrieval to query "What is the validity period of a login session in minutes?" Output the top five results from each method along with their sources. Then pass the evidence retrieved through hybrid retrieval to a real model to generate an answer with source citations.

## 3. Verify updates

Change the login validity period in the source materials to 20 minutes, update both indexes, and run the query again to confirm that the answer and citations use the updated materials.

> In a copy of the assignment's source materials, change the login session validity period to 20 minutes. Update both indexes in sync and ensure that outdated chunks are no longer included in current retrieval results. Run the same query again and output the answer and the updated source materials cited.

## Submission requirements

Submit the code and three screenshots:

1. Index construction results.
2. Three-way retrieval comparison and generated answer.
3. Answer after the update.
